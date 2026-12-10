#import <UIKit/UIKit.h>
#include <stdio.h>
#include <dlfcn.h>
#include <unistd.h>
#include <string.h>

static void report(FILE *log, const char *phase) {
    fprintf(log,"{\"event\":\"%s\",\"motion\":%d,\"crossFade\":%d}\n",phase,
            (int)UIAccessibilityIsReduceMotionEnabled(),(int)UIAccessibilityPrefersCrossFadeTransitions());
    fflush(log);
}
int main(int argc, char **argv) {
    @autoreleasepool {
        FILE *log=fopen("/private/var/tmp/unios-prewarm.ndjson","a");
        if (!log) return 1;
        if (argc > 1 && strcmp(argv[1],"verify")==0) {
            report(log,"end");
            return UIAccessibilityIsReduceMotionEnabled() && UIAccessibilityPrefersCrossFadeTransitions()?0:2;
        }
        while(access("/private/var/idroid/home-ready", F_OK)!=0) sleep(1);
        report(log,"before");
        void *lib=dlopen("/usr/lib/libAccessibility.dylib",RTLD_NOW);
        void (*motion)(Boolean)=lib?dlsym(lib,"_AXSSetReduceMotionEnabled"):NULL;
        void (*fade)(Boolean)=lib?dlsym(lib,"_AXSSetReduceMotionReduceSlideTransitionsEnabled"):NULL;
        if (!motion || !fade) {fprintf(log,"{\"event\":\"missing\"}\n");return 3;}
        motion(true);
        fade(true);
        sleep(2);
        report(log,"set");
        fclose(log);
        execl(argv[0],argv[0],"verify",NULL);
        return 4;
    }
}
