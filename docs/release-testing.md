# Testing a release in a fresh VM

Before each release, install it in a VM that has never seen Dominus and go through the install
the way a new user would. The VM goes back to a clean snapshot after each pass, so your own setup
is never touched and there's nothing to restore.

## Set up the VM (once)

1. Install virt-manager and let your user run VMs, then log out and back in:

   ```bash
   sudo apt install virt-manager
   sudo usermod -aG libvirt "$USER"
   ```

2. Download the Kubuntu 26.04 desktop ISO from kubuntu.org.
3. In virt-manager, connect to QEMU/KVM (`qemu:///system`) and make a VM named `dominus-test` from
   the ISO, with 8 GB of memory, 4 CPUs and a 40 GB disk.
4. Install Kubuntu with a user that can sudo, apply the updates and reboot. Install nothing else:
   no Claude Code, gh, glab or Node. A new user starts from README › What you need, and so does
   each pass.
5. Shut the VM down and take a snapshot named `clean` in virt-manager's Snapshots view (View ›
   Snapshots). If libvirt won't take one, make the VM again with **Customize configuration before
   install** ticked and Firmware set to BIOS.

To go back to it from a terminal:

```bash
virsh -c qemu:///system snapshot-revert dominus-test clean
```

## Before you release: the build

1. On the host, build the working tree into `dist/` and serve it to the VM. `192.168.122.1` is the
   host on libvirt's default network:

   ```bash
   scripts/release.sh --local
   python3 -m http.server 8000 --bind 192.168.122.1 --directory dist
   ```

2. Revert the VM to `clean` and start it.
3. In the VM, download the build and do what the one-line installer does after its download. Set
   `v` to the version in `dist/`:

   ```bash
   v=0.0.1
   wget http://192.168.122.1:8000/dominus-$v-linux-x64.tar.gz
   mkdir -p ~/.local/share/dominus/versions/$v
   tar -xzf dominus-$v-linux-x64.tar.gz -C ~/.local/share/dominus/versions/$v --strip-components=1
   ~/.local/share/dominus/versions/$v/install.sh
   ```

4. Follow README › Install from What you need on, exactly as it's written. Every step should work
   without anything the README doesn't say. Check that:
   - The review lists everything that's missing, Claude Code and the apt packages included.
   - sudo asks once, and on Ubuntu once more for Electron's AppArmor profile.
   - With the sandbox on and Settings › General › Allow local sockets off, a sandboxed agent's
     shell commands run. Turn it on in at least one pass. This is the only check that Claude
     Code's sandbox still needs no more than the installer sets up.
   - Each step in After you install works as written.
   - `dominus` and **Dominus** in the app menu open the app, with its icon.
   - `claude plugin list` shows dominus, diagram-pane, pr-review-toolkit and playwright.
   - An agent started from New agent in a cloned repo shows in Agents, and a proposal it makes
     can be approved in Approvals.
   - Running the installer again asks nothing and changes nothing.
   - `~/.local/state/agent-hub/logs` has no `ERROR` lines.
5. Fix what breaks, build again, revert to `clean` and do the whole pass again.

## After you release: the download

Once `scripts/release.sh` has published the release, revert to `clean` and run the README's
one-line installer exactly as written. It should install the version you just published, and
`dominus` should open it. Only this pass tests the download and its sha256 check.

## From the second release on: the update

Revert to `clean` and install the previous release with the one-line installer. Change a few
settings, add a todo and start an agent. Then copy the new build into the VM and install it with
`dominus install dominus-<version>-linux-x64.tar.gz`. The settings, todos and `.env` should all
still be there, and `dominus rollback` should go back to the previous release.
