#include "protocol.h"

#include <inttypes.h>
#include <stdlib.h>

int main(void)
{
    setvbuf(stdout, NULL, _IONBF, 0);
    mach_port_t bootstrap = MACH_PORT_NULL;
    if (job_bootstrap(&bootstrap)) {
        return 1;
    }

    mach_port_t service = MACH_PORT_NULL;
    kern_return_t result = bootstrap_look_up(bootstrap, SERVICE_NAME, &service);
    // The eager client can run while launchd is still loading other jobs in the cache.
    for (int attempt = 0; result == BOOTSTRAP_UNKNOWN_SERVICE && attempt < 20; ++attempt) {
        usleep(250000);
        result = bootstrap_look_up(bootstrap, SERVICE_NAME, &service);
    }
    if (result != KERN_SUCCESS || !MACH_PORT_VALID(service)) {
        return mach_failed("bootstrap_look_up " SERVICE_NAME, result);
    }
    printf("client lookup pid %d ppid %d name %s\n", getpid(), getppid(), SERVICE_NAME);

    mach_port_t reply_port = MACH_PORT_NULL;
    result = mach_port_allocate(mach_task_self(), MACH_PORT_RIGHT_RECEIVE, &reply_port);
    if (result != KERN_SUCCESS) {
        return mach_failed("allocate reply port", result);
    }
    probe_message request = {
        .header = {
            .msgh_bits = MACH_MSGH_BITS(MACH_MSG_TYPE_COPY_SEND, MACH_MSG_TYPE_MAKE_SEND_ONCE),
            .msgh_size = sizeof(request),
            .msgh_remote_port = service,
            .msgh_local_port = reply_port,
            .msgh_id = REQUEST_ID,
        },
        .nonce = arc4random(),
        .value = REQUEST_VALUE,
    };
    result = mach_msg(&request.header, MACH_SEND_MSG | MACH_SEND_TIMEOUT,
        sizeof(request), 0, MACH_PORT_NULL, IPC_TIMEOUT_MS, MACH_PORT_NULL);
    if (result != MACH_MSG_SUCCESS) {
        return mach_failed("send request", result);
    }

    probe_receive reply = {0};
    result = receive_probe(reply_port, &reply);
    if (result != MACH_MSG_SUCCESS) {
        return mach_failed("receive reply", result);
    }
    pid_t service_pid = probe_sender(&reply, REPLY_ID);
    if (service_pid <= 1 || service_pid == getpid() || reply.message.nonce != request.nonce ||
        reply.message.value != request.value + 1) {
        fputs("invalid service reply\n", stderr);
        return 1;
    }
    printf("client received reply from pid %d nonce %08" PRIx32 " value %" PRIu32 "\n",
        service_pid, reply.message.nonce, reply.message.value);
    return 0;
}
