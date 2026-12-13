# systemd deployment

On Linux with systemd, install from the built app in its final location:

```sh
./cpa-usage service install
# Or pin collection mode in the service command:
./cpa-usage service install --no-collect  # --collect enables collection
./cpa-usage service enable    # start at login
./cpa-usage service start     # start now
./cpa-usage service info      # installed path and unit contents
./cpa-usage service status
journalctl --user -u cpa-usage -f
# After replacing the app file:
./cpa-usage service restart
```

Also supports `service stop` and `service disable`. Installation writes
`~/.config/systemd/user/cpa-usage.service` (or uses `XDG_CONFIG_HOME`) and reloads
systemd. It uses the current Bun executable and the app file's directory as its
working directory, so Bun loads the `.env` beside the app and `data/` stays there.
Run `service install` again if you move the app or Bun. No sudo is needed.
Collection flags are saved in `ExecStart` and override `.env`. Without flags,
the service runs without collection arguments and follows `.env` (enabled by default).

`./cpa-usage service uninstall` stops and disables the service, removes its unit,
and reloads systemd. The app, `.env`, and data are preserved.

This is a user service. Without lingering, systemd stops it after the last login
session ends and starts it again on the next login. Collection stops during that
time, leaving gaps in usage and quota history; `Restart=always` does not prevent
this because the user service manager itself shuts down.

For unattended collection, enable lingering once so the enabled service starts at
boot and keeps running after logout:

```sh
loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger  # should print Linger=yes
```

If enabling lingering requires administrator privileges, use
`sudo loginctl enable-linger "$USER"`.
