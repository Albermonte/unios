#include "protocol.h"

#include <inttypes.h>

int main(void)
{
    setvbuf(stdout, NULL, _IONBF, 0);
    mach_port_t bootstrap = MACH_PORT_NULL;
    if (job_bootstrap(&bootstrap)) {
        return 1;
    }

    mach_port_t service = MACH_PORT_NULL;
    kern_return_t result = bootstrap_check_in(bootstrap, SERVICE_NAME, &service);
    if (result != KERN_SUCCESS || !MACH_PORT_VALID(service)) {
        return mach_failed("bootstrap_check_in " SERVICE_NAME, result);
    }
    printf("service check-in pid %d ppid %d name %s\n", getpid(), getppid(), SERVICE_NAME);

    probe_receive request = {0};
    result = receive_probe(service, &request);
    if (result != MACH_MSG_SUCCESS) {
        return mach_failed("receive request", result);
    }
    const mach_msg_header_t *header = &request.message.header;
    pid_t client_pid = probe_sender(&request, REQUEST_ID);
    if (client_pid <= 1 || client_pid == getpid() || request.message.value != REQUEST_VALUE ||
        !MACH_PORT_VALID(header->msgh_remote_port) ||
        MACH_MSGH_BITS_REMOTE(header->msgh_bits) != MACH_MSG_TYPE_PORT_SEND_ONCE) {
        fputs("invalid client request\n", stderr);
        return 1;
    }

    probe_message reply = {
        .header = {
            .msgh_bits = MACH_MSGH_BITS(MACH_MSG_TYPE_MOVE_SEND_ONCE, 0),
            .msgh_size = sizeof(reply),
            .msgh_remote_port = header->msgh_remote_port,
            .msgh_id = REPLY_ID,
        },
        .nonce = request.message.nonce,
        .value = request.message.value + 1,
    };
    result = mach_msg(&reply.header, MACH_SEND_MSG | MACH_SEND_TIMEOUT,
        sizeof(reply), 0, MACH_PORT_NULL, IPC_TIMEOUT_MS, MACH_PORT_NULL);
    if (result != MACH_MSG_SUCCESS) {
        return mach_failed("send reply", result);
    }
    printf("service sent reply to pid %d nonce %08" PRIx32 " value %" PRIu32 "\n",
        client_pid, reply.nonce, reply.value);
    return 0;
}
