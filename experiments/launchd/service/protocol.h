#ifndef UNIOS_MACH_PROTOCOL_H
#define UNIOS_MACH_PROTOCOL_H

#include <mach/mach.h>
#include <stdint.h>
#include <stdio.h>
#include <unistd.h>

#define SERVICE_NAME "dev.unios.mach-service"

enum {
    REQUEST_ID = 0x554e01,
    REPLY_ID = 0x554e02,
    REQUEST_VALUE = 41,
    IPC_TIMEOUT_MS = 15000,
    BOOTSTRAP_UNKNOWN_SERVICE = 1102,
};

// Device libSystem exports these functions, but the iPhoneOS SDK omits their header.
kern_return_t bootstrap_check_in(mach_port_t bootstrap, const char *name, mach_port_t *port);
kern_return_t bootstrap_look_up(mach_port_t bootstrap, const char *name, mach_port_t *port);

typedef struct {
    mach_msg_header_t header;
    uint32_t nonce;
    uint32_t value;
} probe_message;

typedef struct {
    probe_message message;
    mach_msg_audit_trailer_t trailer;
} probe_receive;

static inline int mach_failed(const char *operation, kern_return_t result)
{
    fprintf(stderr, "%s failed: %#x (%s)\n", operation, (unsigned)result, mach_error_string(result));
    return 1;
}

static inline int job_bootstrap(mach_port_t *port)
{
    if (getppid() != 1) {
        fprintf(stderr, "expected launchd PID 1 as parent, got %d\n", getppid());
        return 1;
    }
    kern_return_t result = task_get_special_port(mach_task_self(), TASK_BOOTSTRAP_PORT, port);
    if (result != KERN_SUCCESS || !MACH_PORT_VALID(*port)) {
        return mach_failed("get launchd bootstrap port", result);
    }
    return 0;
}

static inline mach_msg_return_t receive_probe(mach_port_t port, probe_receive *received)
{
    return mach_msg(&received->message.header,
        MACH_RCV_MSG | MACH_RCV_TIMEOUT | MACH_RCV_TRAILER_ELEMENTS(MACH_RCV_TRAILER_AUDIT),
        0, sizeof(*received), port, IPC_TIMEOUT_MS, MACH_PORT_NULL);
}

static inline pid_t probe_sender(const probe_receive *received, mach_msg_id_t id)
{
    const mach_msg_header_t *header = &received->message.header;
    if (header->msgh_size != sizeof(probe_message) || header->msgh_id != id ||
        (header->msgh_bits & MACH_MSGH_BITS_COMPLEX) ||
        received->trailer.msgh_trailer_type != MACH_MSG_TRAILER_FORMAT_0 ||
        received->trailer.msgh_trailer_size != sizeof(received->trailer)) {
        return -1;
    }
    // Darwin places the sender's PID in slot 5 of the kernel-generated audit token.
    return (pid_t)received->trailer.msgh_audit.val[5];
}

#endif
