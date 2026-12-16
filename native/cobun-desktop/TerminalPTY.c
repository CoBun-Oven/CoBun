#include "TerminalPTY.h"
#include <fcntl.h>
#include <stdlib.h>
#include <stdio.h>
#include <unistd.h>
#include <util.h>
#include <sys/ioctl.h>

// Do not run Swift, Foundation or shell interpolation in a forked GUI process.
pid_t cobun_open_pty(const char *cwd, int *master, int cols) {
    char home[4096], user[1024];
    snprintf(home, sizeof home, "HOME=%s", getenv("HOME") ?: "/");
    snprintf(user, sizeof user, "USER=%s", getenv("USER") ?: "");
    char *env[] = {home, user, "TERM=xterm-256color", "SHELL=/bin/zsh", "LANG=en_US.UTF-8",
        "PROMPT=%F{cyan}%1~%f %F{green}❯%f ",
        "PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", NULL};
    char *args[] = {"zsh", "-f", "-i", NULL};
    struct winsize size = {.ws_col=(unsigned short)cols, .ws_row=24};
    int fdLimit = getdtablesize();
    pid_t pid = forkpty(master, NULL, NULL, &size);
    if (pid == 0) {
        for (int fd = 3; fd < fdLimit; ++fd) close(fd);
        if (chdir(cwd) != 0) _exit(126);
        execve("/bin/zsh", args, env);
        _exit(127);
    }
    if (pid > 0) {
        fcntl(*master, F_SETFD, FD_CLOEXEC);
        fcntl(*master, F_SETFL, O_NONBLOCK);
    }
    return pid;
}

int cobun_size_pty(int master, unsigned short cols, unsigned short rows) {
    struct winsize size = {.ws_col=cols, .ws_row=rows};
    return ioctl(master, TIOCSWINSZ, &size);
}
