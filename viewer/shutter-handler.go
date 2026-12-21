package room

import (
    "net/http"

    "github.com/m1k1o/neko/server/pkg/auth"
    "github.com/m1k1o/neko/server/pkg/shutter"
    "github.com/m1k1o/neko/server/pkg/utils"
)

func (h *RoomHandler) shutter(w http.ResponseWriter, r *http.Request) error {
    session, ok := auth.GetSession(r)
    if !ok { return utils.HttpForbidden("viewer session required") }
    w.Header().Set("Cache-Control", "no-store")
    if r.Method == http.MethodPost {
        if r.Header.Get("X-FishTank-Shutter") != "1" {
            return utils.HttpForbidden("missing shutter header")
        }
        var change struct { Closed *bool `json:"closed"` }
        if err := utils.HttpJsonRequest(w, r, &change); err != nil || change.Closed == nil {
            return utils.HttpBadRequest("closed is required")
        }
        shutter.Capture.Lock()
        defer shutter.Capture.Unlock()
        if *change.Closed && h.capture.Broadcast().Started() {
            return utils.HttpError(http.StatusConflict, "Stop recording before closing the shutter.")
        }
        shutter.Lock()
        permitted := session.IsHost() && (shutter.Owner == "" || shutter.Owner == session.ID())
        if !permitted {
            shutter.Unlock()
            return utils.HttpForbidden("only the current controller can change the shutter")
        }
        owner := ""
        if *change.Closed { owner = session.ID() }
        err := shutter.Set(owner)
        shutter.Unlock()
        if err != nil { return utils.HttpInternalServerError().WithInternalErr(err) }
    }
    shutter.Lock()
    status := map[string]bool{
        "closed": shutter.Owner != "",
        "controller": session.IsHost() && (shutter.Owner == "" || shutter.Owner == session.ID()),
    }
    shutter.Unlock()
    return utils.HttpSuccess(w, status)
}
