#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/* Use the release's locked Mise config, not the caller's pins.
 * Follow links so shims and direct calls use the same files. */
int main(int argc, char **argv) {
  char executable[PATH_MAX], root[PATH_MAX], cwd[PATH_MAX];
  char config[PATH_MAX], entry[PATH_MAX];
  uint32_t size = sizeof(executable);
  if (_NSGetExecutablePath(executable, &size) != 0 ||
      !realpath(executable, root) || !getcwd(cwd, sizeof(cwd))) {
    fputs("Agent Sandbox: could not resolve the installation or working "
          "directory.\n",
          stderr);
    return 1;
  }
  char *slash = strrchr(root, '/');
  if (!slash)
    return 1;
  *slash = '\0';
  if (snprintf(config, sizeof(config), "%s/mise.toml", root) >=
          (int)sizeof(config) ||
      snprintf(entry, sizeof(entry), "%s/packages/cli/src/sandbox.ts", root) >=
          (int)sizeof(entry) ||
      access(config, R_OK) || access(entry, R_OK)) {
    fputs("Agent Sandbox: missing release runtime files. Extract the complete "
          "archive.\n",
          stderr);
    return 1;
  }
  /* Trust only this distribution's shipped config for this process. */
  if (setenv("MISE_TRUSTED_CONFIG_PATHS", config, 1) != 0) {
    perror("Agent Sandbox: set Mise config path");
    return 1;
  }
  char *launch[] = {"mise",
                    "-C",
                    root,
                    "exec",
                    "--",
                    "sh",
                    "-c",
                    "cd \"$1\" || exit; shift; exec node \"$@\"",
                    "agent-sandbox",
                    cwd,
                    entry};
  const size_t prefix = sizeof(launch) / sizeof(launch[0]);
  char **args = calloc(prefix + argc, sizeof(char *));
  if (!args)
    return 1;
  memcpy(args, launch, sizeof(launch));
  for (int i = 1; i < argc; i++)
    args[prefix + i - 1] = argv[i];
  execvp("mise", args);
  /* GUI-hosted palettes may not inherit the login shell's Mise PATH. */
  const char *home = getenv("HOME");
  char user_mise[PATH_MAX];
  if (home && snprintf(user_mise, sizeof(user_mise), "%s/.local/bin/mise",
                       home) < (int)sizeof(user_mise))
    execv(user_mise, args);
  execv("/opt/homebrew/bin/mise", args);
  execv("/usr/local/bin/mise", args);
  perror("Agent Sandbox: cannot run Mise (install mise and put it on PATH)");
  free(args);
  return 1;
}
