// System services that only the App Store edition uses. A sandboxed application
// cannot write a LaunchAgent, so login start goes through SMAppService.
#include <sys/sysctl.h>
#include <unistd.h>
#import <AppKit/AppKit.h>
#import <ServiceManagement/ServiceManagement.h>

/// 1 for a login item that will start, 2 when the user must approve it in System Settings, else 0.
int blincho_login_item_status(void) {
    switch (SMAppService.mainAppService.status) {
        case SMAppServiceStatusEnabled: return 1;
        case SMAppServiceStatusRequiresApproval: return 2;
        default: return 0;
    }
}

bool blincho_login_item_set(bool enabled) {
    @autoreleasepool {
        NSError *error = nil;
        SMAppService *service = SMAppService.mainAppService;
        BOOL changed = enabled ? [service registerAndReturnError:&error] : [service unregisterAndReturnError:&error];
        if (!changed) NSLog(@"Blincho: login item change failed: %@", error);
        return changed;
    }
}

void blincho_login_item_settings(void) {
    [SMAppService openSystemSettingsLoginItems];
}

/// Valid only while the application finishes launching: later events replace the launch event.
bool blincho_launched_as_login_item(void) {
    NSAppleEventDescriptor *event = NSAppleEventManager.sharedAppleEventManager.currentAppleEvent;
    return event.eventClass == kCoreEventClass && event.eventID == kAEOpenApplication
        && [event paramDescriptorForKeyword:keyAEPropData].enumCodeValue == keyAELaunchedAsLogInItem;
}

bool blincho_open_url(const char *value) {
    @autoreleasepool {
        NSURL *url = value ? [NSURL URLWithString:[NSString stringWithUTF8String:value]] : nil;
        return url && [NSWorkspace.sharedWorkspace openURL:url];
    }
}

// Write the process IDs of this user and return their number, or -1. The
// sandbox denies proc_listallpids and pgrep, but allows this sysctl.
int blincho_user_processes(pid_t *pids, int capacity) {
    int name[] = {CTL_KERN, KERN_PROC, KERN_PROC_UID, (int)getuid()};
    size_t size = 0;
    if (sysctl(name, 4, NULL, &size, NULL, 0) != 0) return -1;
    // Processes may start between the two calls.
    size += 64 * sizeof(struct kinfo_proc);
    struct kinfo_proc *processes = malloc(size);
    if (!processes) return -1;
    int count = -1;
    if (sysctl(name, 4, processes, &size, NULL, 0) == 0) {
        count = MIN(capacity, (int)(size / sizeof(*processes)));
        for (int index = 0; index < count; index++) pids[index] = processes[index].kp_proc.p_pid;
    }
    free(processes);
    return count;
}
