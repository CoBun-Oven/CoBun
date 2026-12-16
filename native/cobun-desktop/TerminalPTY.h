#include <sys/types.h>

pid_t cobun_open_pty(const char *cwd, int *master, int cols);
int cobun_size_pty(int master, unsigned short cols, unsigned short rows);
