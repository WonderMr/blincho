#import <Foundation/Foundation.h>
#import <Security/Security.h>

// The same anchors as the default designated requirement of a Developer ID
// application: Apple's root, the Developer ID intermediate and leaf markers.
static NSString *const BlinchoDeveloperID =
    @"anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists "
    @"and certificate leaf[field.1.2.840.113635.100.6.1.13] exists";

static BOOL blincho_valid_team(NSString *team) {
    return [team rangeOfString:@"^[A-Z0-9]{10}$" options:NSRegularExpressionSearch].location != NSNotFound;
}

static SecRequirementRef blincho_requirement(NSString *text) CF_RETURNS_RETAINED {
    SecRequirementRef requirement = NULL;
    if (SecRequirementCreateWithString((__bridge CFStringRef)text, kSecCSDefaultFlags, &requirement) != errSecSuccess) return NULL;
    return requirement;
}

/// Copy the Team ID of the running process when it carries a valid Developer ID
/// signature. Ad hoc, development and App Store signatures return 0. This runs
/// at startup, so it never waits for the network.
int blincho_running_team(char *output, size_t capacity) {
    @autoreleasepool {
        SecCodeRef code = NULL;
        SecStaticCodeRef file = NULL;
        CFDictionaryRef information = NULL;
        SecRequirementRef requirement = blincho_requirement(BlinchoDeveloperID);
        int result = 0;
        if (requirement && SecCodeCopySelf(kSecCSDefaultFlags, &code) == errSecSuccess
            && SecCodeCheckValidity(code, kSecCSNoNetworkAccess, requirement) == errSecSuccess
            && SecCodeCopyStaticCode(code, kSecCSDefaultFlags, &file) == errSecSuccess
            && SecCodeCopySigningInformation(file, kSecCSSigningInformation, &information) == errSecSuccess) {
            NSString *team = ((__bridge NSDictionary *)information)[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
            if ([team isKindOfClass:NSString.class] && blincho_valid_team(team)
                && [team getCString:output maxLength:capacity encoding:NSASCIIStringEncoding]) result = 1;
        }
        if (information) CFRelease(information);
        if (file) CFRelease(file);
        if (code) CFRelease(code);
        if (requirement) CFRelease(requirement);
        return result;
    }
}

static BOOL blincho_supports_system(NSString *minimum) {
    if (![minimum isKindOfClass:NSString.class]) return NO;
    NSArray<NSString *> *parts = [minimum componentsSeparatedByString:@"."];
    if (parts.count < 1 || parts.count > 3) return NO;
    NSInteger numbers[3] = {0, 0, 0};
    for (NSUInteger index = 0; index < parts.count; index++) {
        if ([parts[index] rangeOfString:@"^[0-9]{1,4}$" options:NSRegularExpressionSearch].location == NSNotFound) return NO;
        numbers[index] = parts[index].integerValue;
    }
    return [NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:(NSOperatingSystemVersion){numbers[0], numbers[1], numbers[2]}];
}

/// Accept a bundle only when every nested file matches a Developer ID signature
/// from the given team, and its sealed Info.plist carries the expected identity.
/// Without the notarization check it makes no network request, because it runs
/// on Quit and could delay logout. Returns 1 when valid, 0 when rejected.
int blincho_verify_bundle(const char *path, const char *team_id, const char *bundle_id, const char *version, int require_notarized) {
    @autoreleasepool {
        NSString *location = path ? [NSString stringWithUTF8String:path] : nil;
        NSString *team = team_id ? [NSString stringWithUTF8String:team_id] : nil;
        NSString *identifier = bundle_id ? [NSString stringWithUTF8String:bundle_id] : nil;
        NSString *expected = version ? [NSString stringWithUTF8String:version] : nil;
        // Values become part of a requirement expression, so reject quoting.
        if (!location.length || !team || !blincho_valid_team(team) || !expected.length || !identifier
            || [identifier rangeOfString:@"^[A-Za-z0-9.-]+$" options:NSRegularExpressionSearch].location == NSNotFound) return 0;
        NSString *text = [NSString stringWithFormat:@"%@ and identifier \"%@\" and certificate leaf[subject.OU] = \"%@\"%@",
            BlinchoDeveloperID, identifier, team, require_notarized ? @" and notarized" : @""];
        SecRequirementRef requirement = blincho_requirement(text);
        SecStaticCodeRef code = NULL;
        CFDictionaryRef information = NULL;
        int result = 0;
        SecCSFlags flags = kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate;
        if (!require_notarized) flags |= kSecCSNoNetworkAccess;
        if (requirement
            && SecStaticCodeCreateWithPath((__bridge CFURLRef)[NSURL fileURLWithPath:location isDirectory:YES], kSecCSDefaultFlags, &code) == errSecSuccess
            && SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess
            && SecCodeCopySigningInformation(code, kSecCSSigningInformation, &information) == errSecSuccess) {
            NSDictionary *plist = ((__bridge NSDictionary *)information)[(__bridge NSString *)kSecCodeInfoPList];
            if ([plist isKindOfClass:NSDictionary.class]
                && [plist[@"CFBundleIdentifier"] isEqual:identifier]
                && [plist[@"CFBundleShortVersionString"] isEqual:expected]
                && blincho_supports_system(plist[@"LSMinimumSystemVersion"])) result = 1;
        }
        if (information) CFRelease(information);
        if (code) CFRelease(code);
        if (requirement) CFRelease(requirement);
        return result;
    }
}
