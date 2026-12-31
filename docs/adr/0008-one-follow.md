# ADR-0008: one follow — only one `follow` reads a runs directory

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-27 |
| **Package** | `dop_yard.follow_lock` · amends P5 as [ADR-0005](0005-follow.md) states it |

## Context

The `follow` of [ADR-0005](0005-follow.md) takes no lock.
The yard replaces rows by key, so nothing shows twice, but two `follow`s on one runs directory send everything twice against the monthly allowance, and a late row of a still running attempt can delete content that the other one already sent.
An operator who runs `follow` as a service easily starts a second one by hand.

## Decision

A `follow` holds a lock on each of its runs directories for as long as it lives, and takes all of them before its first request to the yard.
When another process of the user holds one of them, it ends with exit code `1`, so a supervisor tries again and takes over once the other one ends.
It names the directory and the PID of the running `follow`, and prints the `kill` line to copy.
A refused `follow` lets go of the locks it took before another one takes its own.
When the running `follow` ends while the second one reads its PID, the second one takes the lock and starts.

- The lock is an `flock`, so the kernel releases it however the process ends.
- A runs directory is locked by two files: one named by a hash of its resolved path, which holds when the directory is made anew or does not exist yet, and, once it exists, one named by a hash of its device and inode, which holds under every other path of it, such as another case on a case-insensitive file system.
- The file for a device and inode holds the resolved path of the running `follow` beside its PID, because the lock can outlive the directory at that path: a moved directory keeps its device and inode, and a file system such as ext4 gives those of a removed one to the next directory.
- When only the file for the device and inode is taken, the second `follow` looks at the recorded path.
  If that path is no longer the same device and inode, the running `follow` does not read this directory, and the second one goes on with the path lock alone.
  It is refused otherwise, also when the file holds no whole path or the path cannot be looked at.
- A `follow` takes its locks while it holds a further lock on the file `gate` in the folder, so none reads the path of an earlier holder from a file that another one writes.
- `follow` resolves each runs directory once and reads what it locked, so a symlink that moves does not take it to another directory.
  It reads and sends nothing of one while a symlink stands anywhere in that path.
- The home is looked up when the lock is taken, so only `follow` needs an entry in the user database.
- The folder is `~/.local/state/dop-yard/follow`, mode `0700`, in the home of the user database entry.
  `XDG_RUNTIME_DIR`, `XDG_STATE_HOME` and `HOME` do not choose it: they can differ between a service and a shell, and two folders would let both run.
- A folder or file that is a symlink or belongs to somebody else is refused, and no lock is ever placed in a shared `/tmp`.
- The PID and the path in a file are hints: the lock alone says whether a `follow` runs, the `kill` line is printed only for a plain number, and the recorded path is never printed.

## Amended premises

**P5. The network belongs to five commands of ADR-0003 and to `post add`.**
`login`, `push`, `follow`, `remove` and `logout` reach the network.
They write the session, and `follow` also the files of its locks, outside every runs directory.
`follow` writes nothing else: nothing in a runs directory, and no record of what it sent, which it asks the yard.
It locks nothing that dopflow reads or writes, so no run waits for it or fails by it.
The view, the workflow view and `--export` stay offline and read-only, and take no lock; `dop_yard.account` holds all network code, and the server imports neither it nor `dop_yard.follow`.

## Consequences

- The lock is per user and machine: two users or two machines can still follow the same directory.
- A `follow` of a version without the lock is not seen.
- A `follow` needs a home folder it can write to.
- A directory that does not exist when a `follow` starts is locked by its path alone, so another path of it, made later, is not seen by that `follow`'s lock.
- A runs directory that is moved aside and made anew under a running `follow` is held by its path alone: the `follow` reads the new directory and takes no lock on its device and inode, so a second `follow` through a path that resolves to another name, such as a bind mount or another case on a case-insensitive file system, starts beside it.
- The same holds for a `follow` that went on with the path lock alone: it never takes the lock for the device and inode later, so the limit lasts as long as it runs itself.
- The recorded path is looked at when a `follow` starts: a link made later from that path to the moved directory lets both read it.
