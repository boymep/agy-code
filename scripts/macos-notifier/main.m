#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

static BOOL isSafeLaunchURL(NSURL *url) {
  if (!url || !url.scheme || url.scheme.length == 0) {
    return NO;
  }
  NSString *scheme = url.scheme.lowercaseString;
  unichar first = [scheme characterAtIndex:0];
  if (first < 'a' || first > 'z') {
    return NO;
  }
  if ([scheme isEqualToString:@"file"] ||
      [scheme isEqualToString:@"javascript"] ||
      [scheme isEqualToString:@"applescript"] ||
      [scheme isEqualToString:@"data"] ||
      [scheme isEqualToString:@"http"] ||
      [scheme isEqualToString:@"https"] ||
      [scheme isEqualToString:@"ssh"] ||
      [scheme isEqualToString:@"smb"] ||
      [scheme isEqualToString:@"afp"] ||
      [scheme isEqualToString:@"vnc"] ||
      [scheme isEqualToString:@"shortcuts"] ||
      [scheme isEqualToString:@"scripteditor"]) {
    return NO;
  }
  NSCharacterSet *allowed = [NSCharacterSet
      characterSetWithCharactersInString:
          @"abcdefghijklmnopqrstuvwxyz0123456789+.-"];
  if ([scheme rangeOfCharacterFromSet:[allowed invertedSet]].location !=
      NSNotFound) {
    return NO;
  }
  NSString *host = url.host.lowercaseString;
  NSString *path = url.path;
  return [host isEqualToString:@"boymep.agy-code"] &&
         [path isEqualToString:@"/focus"];
}

@interface AgyNotifierDelegate
    : NSObject <NSApplicationDelegate, UNUserNotificationCenterDelegate>
@property(nonatomic, copy, nullable) NSString *notifyTitle;
@property(nonatomic, copy, nullable) NSString *notifyMessage;
@property(nonatomic, copy, nullable) NSString *openUri;
@property(nonatomic, copy, nullable) NSString *activateBundleId;
@property(nonatomic, assign) BOOL handledClick;
@end

@implementation AgyNotifierDelegate

- (void)parseArguments {
  NSArray<NSString *> *args = [[NSProcessInfo processInfo] arguments];
  for (NSUInteger i = 1; i < args.count; i++) {
    NSString *flag = args[i];
    if (i + 1 >= args.count) {
      break;
    }
    NSString *val = args[i + 1];
    if ([flag isEqualToString:@"-title"]) {
      self.notifyTitle = val;
      i++;
    } else if ([flag isEqualToString:@"-message"]) {
      self.notifyMessage = val;
      i++;
    } else if ([flag isEqualToString:@"-open"]) {
      self.openUri = val;
      i++;
    } else if ([flag isEqualToString:@"-activate"]) {
      self.activateBundleId = val;
      i++;
    }
  }
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
  (void)notification;
  [self parseArguments];

  UNUserNotificationCenter *center =
      [UNUserNotificationCenter currentNotificationCenter];
  center.delegate = self;

  if (self.notifyMessage.length > 0 || self.notifyTitle.length > 0) {
    [self postNotificationWithCenter:center];
  } else {
    // Launched by macOS on notification click; exit cleanly if no delegate callback fires.
    dispatch_after(
        dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5.0 * NSEC_PER_SEC)),
        dispatch_get_main_queue(), ^{
          if (!self.handledClick) {
            [NSApp terminate:nil];
          }
        });
  }
}

- (void)postNotificationWithCenter:(UNUserNotificationCenter *)center {
  // Watchdog: avoid leaking a background process if auth prompt is ignored or usernoted stalls.
  dispatch_after(
      dispatch_time(DISPATCH_TIME_NOW, (int64_t)(30.0 * NSEC_PER_SEC)),
      dispatch_get_main_queue(), ^{
        if (!self.handledClick) {
          exit(0);
        }
      });

  [center
      requestAuthorizationWithOptions:UNAuthorizationOptionAlert
                    completionHandler:^(BOOL granted,
                                        NSError *_Nullable error) {
                      if (error != nil) {
                        fprintf(stderr, "AgyCodeNotifier auth error: %s\n",
                                error.localizedDescription.UTF8String);
                        dispatch_async(dispatch_get_main_queue(), ^{
                          if (!self.handledClick) {
                            exit(1);
                          }
                        });
                        return;
                      }
                      if (!granted) {
                        dispatch_async(dispatch_get_main_queue(), ^{
                          if (!self.handledClick) {
                            exit(0);
                          }
                        });
                        return;
                      }

                      UNMutableNotificationContent *content =
                          [[UNMutableNotificationContent alloc] init];
                      content.title = self.notifyTitle.length > 0
                                          ? self.notifyTitle
                                          : @"Agy Code";
                      content.body = self.notifyMessage ?: @"";
                      content.sound = nil;

                      NSMutableDictionary *userInfo =
                          [[NSMutableDictionary alloc] init];
                      if (self.openUri.length > 0) {
                        userInfo[@"open"] = self.openUri;
                      }
                      if (self.activateBundleId.length > 0) {
                        userInfo[@"activate"] = self.activateBundleId;
                      }
                      content.userInfo = userInfo;

                      NSString *identifier = [[NSUUID UUID] UUIDString];
                      UNNotificationRequest *request =
                          [UNNotificationRequest requestWithIdentifier:identifier
                                                               content:content
                                                               trigger:nil];

                      [center
                          addNotificationRequest:request
                           withCompletionHandler:^(NSError *_Nullable addErr) {
                             if (addErr != nil) {
                               fprintf(stderr,
                                       "AgyCodeNotifier delivery error: %s\n",
                                       addErr.localizedDescription.UTF8String);
                             }
                             dispatch_after(
                                 dispatch_time(DISPATCH_TIME_NOW,
                                               (int64_t)(150 * NSEC_PER_MSEC)),
                                 dispatch_get_main_queue(), ^{
                                   if (!self.handledClick) {
                                     exit(addErr != nil ? 1 : 0);
                                   }
                                 });
                           }];
                    }];
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:
             (void (^)(UNNotificationPresentationOptions options))
                 completionHandler {
  (void)center;
  (void)notification;
  if (@available(macOS 11.0, *)) {
    completionHandler(UNNotificationPresentationOptionBanner |
                      UNNotificationPresentationOptionList);
  } else {
    completionHandler(0);
  }
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
    didReceiveNotificationResponse:(UNNotificationResponse *)response
             withCompletionHandler:(void (^)(void))completionHandler {
  (void)center;
  dispatch_async(dispatch_get_main_queue(), ^{
    self.handledClick = YES;
  });

  if ([response.actionIdentifier
          isEqualToString:UNNotificationDefaultActionIdentifier]) {
    NSDictionary *info = response.notification.request.content.userInfo;
    NSString *openStr =
        [info[@"open"] isKindOfClass:[NSString class]] ? info[@"open"] : nil;
    NSString *bundleId =
        [info[@"activate"] isKindOfClass:[NSString class]]
            ? info[@"activate"]
            : nil;

    BOOL opened = NO;
    if (openStr.length > 0) {
      NSURL *url = [NSURL URLWithString:openStr];
      if (isSafeLaunchURL(url)) {
        opened = [[NSWorkspace sharedWorkspace] openURL:url];
      }
    }

    if (!opened && bundleId.length > 0) {
      NSURL *appUrl = [[NSWorkspace sharedWorkspace]
          URLForApplicationWithBundleIdentifier:bundleId];
      if (appUrl != nil) {
        NSWorkspaceOpenConfiguration *cfg =
            [NSWorkspaceOpenConfiguration configuration];
        cfg.activates = YES;
        __block BOOL finished = NO;
        void (^finish)(void) = ^{
          if (finished) {
            return;
          }
          finished = YES;
          completionHandler();
          dispatch_after(
              dispatch_time(DISPATCH_TIME_NOW, (int64_t)(150 * NSEC_PER_MSEC)),
              dispatch_get_main_queue(), ^{
                [NSApp terminate:nil];
              });
        };
        dispatch_after(
            dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3.0 * NSEC_PER_SEC)),
            dispatch_get_main_queue(), finish);
        [[NSWorkspace sharedWorkspace]
            openApplicationAtURL:appUrl
                   configuration:cfg
               completionHandler:^(NSRunningApplication *_Nullable app,
                                   NSError *_Nullable err) {
                 (void)app;
                 (void)err;
                 dispatch_async(dispatch_get_main_queue(), finish);
               }];
        return;
      }
    }
  }

  completionHandler();
  dispatch_after(
      dispatch_time(DISPATCH_TIME_NOW, (int64_t)(250 * NSEC_PER_MSEC)),
      dispatch_get_main_queue(), ^{
        [NSApp terminate:nil];
      });
}

@end

int main(int argc, const char *argv[]) {
  (void)argc;
  (void)argv;
  @autoreleasepool {
    NSApplication *app = [NSApplication sharedApplication];
    AgyNotifierDelegate *delegate = [[AgyNotifierDelegate alloc] init];
    app.delegate = delegate;
    [app run];
  }
  return 0;
}
