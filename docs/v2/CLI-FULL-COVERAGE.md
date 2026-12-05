# CLI-FULL-COVERAGE — full inventory probe

Generated: 2026-12-05T15:08:26.815Z

| 项 | 值 |
|---|---:|
| merged specs | 356 |
| Tier A | 43 |
| Tier B | 342 |
| WSL / Windows | 345 / 11 |
| launched | 341 |
| missing | 4 |
| no-exit (launched, >3s) | 11 |
| build-error | 0 |

`launched` = the executor started the process (any exit code); it does not judge help/version semantics.

## Failures

| name | side | status | detail |
|---|---|---|---|
| amass | wsl | no-exit | timed out |
| checksec | wsl | missing | exit 127: env: 'checksec': No such file or directory |
| cuobjdump | wsl | missing | exit 127: env: 'cuobjdump': No such file or directory |
| fping | wsl | no-exit | timed out |
| fplll | wsl | no-exit | timed out |
| frida | wsl | no-exit | timed out |
| frida-server | wsl | no-exit | timed out |
| gdb | wsl | no-exit | timed out |
| gdb-multiarch | wsl | no-exit | timed out |
| jd-gui | wsl | no-exit | timed out |
| nvdisasm | wsl | missing | exit 127: env: 'nvdisasm': No such file or directory |
| ptxas | wsl | missing | exit 127: env: 'ptxas': No such file or directory |
| qsstv | wsl | no-exit | timed out |
| testssl.sh | wsl | no-exit | timed out |
| tshark | wsl | no-exit | timed out |
