// One Neko process serves one Tank. The same lock serializes controller
// changes and shutter transitions. Capture protects longer-running API calls.
package shutter

import (
    "os"
    "sync"
)

var (
    state sync.RWMutex
    Capture sync.Mutex
    Owner string
)

const marker = "/tmp/.fishtank-shutter"

func init() {
    // Never silently reopen a private desktop after a supervisor restart.
    if _, err := os.Stat(marker); !os.IsNotExist(err) {
        Owner = "restart-required"
    }
}

func Lock() { state.Lock() }
func Unlock() { state.Unlock() }

func Hidden(viewer string) bool {
    state.RLock()
    defer state.RUnlock()
    return Owner != "" && Owner != viewer
}

// Caller holds the state lock.
func Set(owner string) error {
    if owner != "" {
        if err := os.WriteFile(marker, nil, 0600); err != nil { return err }
    } else if err := os.Remove(marker); err != nil && !os.IsNotExist(err) {
        return err
    }
    Owner = owner
    return nil
}
