/* os_wasm.c */
int RealWaitForChar(int fd, long msec, int *check_for_gpm, int *interrupted);
void mch_wasm_delay(long msec);
/* vim: set ft=c : */
