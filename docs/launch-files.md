# Instance files

An instance file is a YAML description of one instance, so a long command line becomes a file you can keep in git, review and reuse.

```yaml
# workshop.yaml
kind: vm
name: nvidia-h100-workshop
params:
  cloud: shadeform
  vendor: scaleway
  region: paris-france-1
  ssh_key_id: ${SHADEFORM_SSH_KEY_ID}
  hours: 4
  app: jupyter          # without it the VM gets an ssh login only, nothing installed
  login_sudo: false
```

```bash
labagent instance create -f workshop.yaml --dry-run      # show the steps, create nothing
labagent instance create -f workshop.yaml
labagent instance delete nvidia-h100-workshop             # delete needs only the name
labagent instance create quick-test -f workshop.yaml --param hours=2      # flags win over the file
```

| Key | Meaning |
|---|---|
| `kind` | `vm` or `container`. Optional: without it, the cloud decides. If `--kind` is given too, they must be the same |
| `name` | The instance name (state key, cloud tag). Default: the name on the command line, else the kind's own default |
| `params` | The kind's settings, the same names as `--param`. `labagent instance kinds --json` lists them |
| `cohort` | Optional. The group this machine is for, e.g. `cohort: "Fall workshop"`. labagent only records it (`labagent instance list --json`, `~/.labagent/instances.json`); a console that reads that record can attach the machine to it. `--cohort` on the command line wins. Up to 80 characters, one line |
| `description` | Free text for people. Ignored |

Any other top-level key is an error, so a typo such as `param:` is caught instead of silently ignored. A file from an earlier release is caught the
same way: `pack:` and `class:` are refused with the key to write instead (`kind:` and `cohort:`). A misspelled setting name is caught the same way as
on the command line.

**It behaves exactly like the flags.** Every value becomes the string the command line would have given: `hours: 6` is `6`, `true` is `true`, a list is a comma list (`vms: [a, b]` is `a,b`). A key with no value means "use the kind's default". Only `true` and `false` are booleans: `yes`, `no`, `on` and `off` stay text, so `login_sudo: no` means what `--param login_sudo=no` means. A plain value never needs quotes unless it would look like something else (`'1.10'`).

**Secrets stay out of the file.** `${NAME}` is replaced from the environment, `${NAME:-fallback}` uses the fallback when `NAME` is unset or empty, and a missing variable with no fallback stops the run and names the variable. Keep tokens and keys in the environment or in `~/.labagent/credentials`, not in a file you commit.

The file is read with a safe YAML loader (no code runs) and must be UTF-8 text under 1 MB. Aliases (`*name`) and a key written twice are errors, and only `true` and `false` are booleans: `yes`, `no`, `on` and `off` stay text, and `007`, `0x10` and `1:30` stay text instead of becoming octal, hex and base 60.

`examples/` has a commented file for each cloud and mode. A job document for a console (`--job`) is a different format: see [job-contract.md](job-contract.md).
