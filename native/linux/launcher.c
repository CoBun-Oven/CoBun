// Give only this fixed entry point a dedicated AppArmor identity for WebKit.
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    char *const args[] = {"/usr/bin/python3", "-I", "-B",
                          "/usr/lib/cobun-desktop/desktop.py",
                          argc == 2 && strcmp(argv[1], "--smoke-test") == 0
                              ? "--smoke-test" : NULL,
                          NULL};
    execv(args[0], args);
    return 127;
}
