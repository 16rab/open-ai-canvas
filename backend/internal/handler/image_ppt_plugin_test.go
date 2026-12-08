package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/auth"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func TestImagePPTPluginLifecycleRoutes(t *testing.T) {
	archive, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", "image-ppt.yingce-plugin"))
	if err != nil {
		t.Fatal(err)
	}
	officialDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(officialDir, "image-ppt.yingce-plugin"), archive, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", officialDir)
	dir := t.TempDir()
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: filepath.Join(dir, "ppt.db")})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"owner", "reader", "admin"} {
		role := model.UserRoleUser
		if id == "admin" {
			role = model.UserRoleAdmin
		}
		if err := db.Create(&model.User{ID: id, Username: id, Email: id + "@example.invalid", Role: role, Status: model.UserStatusActive}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.AuthSession{ID: id, UserID: id, TokenHash: auth.HashToken("fixture"), ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
			t.Fatal(err)
		}
	}
	svc := service.New(repository.New(db), dir)
	t.Cleanup(func() { _ = svc.Close() })
	router := gin.New()
	api := router.Group("/api")
	RegisterPluginRoutes(api, svc)
	RegisterImagePPTRoutes(api, svc)
	request := func(want int, method, path, user, body string, reasons ...string) json.RawMessage {
		t.Helper()
		req := httptest.NewRequest(method, "/api"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if user != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: user + ".fixture"})
		}
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, req)
		var envelope struct {
			Code   int             `json:"code"`
			Data   json.RawMessage `json:"data"`
			Reason string          `json:"reason"`
		}
		if recorder.Code != want || json.Unmarshal(recorder.Body.Bytes(), &envelope) != nil || (want == http.StatusOK) != (envelope.Code == 0) || (len(reasons) > 0 && envelope.Reason != reasons[0]) {
			t.Fatalf("%s %s (%s) = %d %s, want %d", method, path, user, recorder.Code, recorder.Body.String(), want)
		}
		return envelope.Data
	}
	const projects = "/image-ppt/v1/projects"
	const activation = "/plugins/image-ppt/activation"
	const availability = "/admin/plugins/image-ppt/availability"
	const draft = `{"title":"Existing PPT","aspectRatio":"16:9","outline":"PPT outline","pages":[]}`

	catalog := request(200, "GET", "/plugins", "owner", "")
	var listing struct {
		Plugins []service.PluginView               `json:"plugins"`
		States  map[string]service.PluginStateView `json:"states"`
	}
	if err := json.Unmarshal(catalog, &listing); err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, plugin := range listing.Plugins {
		if plugin.Manifest.ID == service.PluginImagePPT {
			found = plugin.Manifest.Trusted && plugin.Management.Kind == "application" && plugin.Management.ActivationScope == "user"
		}
	}
	state := listing.States[service.PluginImagePPT]
	if !found || !state.PlatformAvailable || !state.CanToggle || state.EffectiveEnabled {
		t.Fatalf("PPT package does not start as a selectable official application: %#v", state)
	}
	request(401, "GET", projects, "", "")
	request(403, "GET", projects, "owner", "")
	request(403, "POST", projects, "owner", draft)
	request(200, "PUT", activation, "owner", `{"enabled":true}`)
	created := request(200, "POST", projects, "owner", draft)
	var project struct {
		ID    string `json:"id"`
		Title string `json:"title"`
	}
	if err := json.Unmarshal(created, &project); err != nil || project.ID == "" || project.Title != "Existing PPT" {
		t.Fatalf("invalid created project: %s (%v)", created, err)
	}
	path := projects + "/" + project.ID
	request(403, "GET", path, "reader", "")
	request(200, "PUT", activation, "reader", `{"enabled":true}`)
	request(404, "GET", path, "reader", "")
	request(200, "GET", path+"/assets", "owner", "")
	request(200, "PUT", activation, "owner", `{"enabled":false}`)
	for _, suffix := range []string{"/quotes", "/generations", "/export-manifest", "/assets"} {
		request(403, "POST", path+suffix, "owner", "{}")
	}
	request(403, "GET", path+"/assets", "owner", "")
	request(200, "PUT", activation, "owner", `{"enabled":true}`)
	request(200, "PUT", availability, "admin", `{"available":false}`)
	request(403, "GET", path, "owner", "")
	request(403, "GET", projects, "reader", "")
	request(200, "PUT", availability, "admin", `{"available":true}`)
	if reopened := request(200, "GET", path, "owner", ""); string(reopened) != string(created) {
		t.Fatalf("project changed after plugin disable/enable: %s", reopened)
	}

	t.Run("creation drafts", func(t *testing.T) {
		const drafts = "/image-ppt/drafts"
		const input = `{"title":" Original ","state":{"original":"data:application/pdf;base64,AAEC","pages":[1]}}`
		const update = `{"title":"Updated","state":{"value":2},"revision":1}`
		const invalid = "image_ppt_draft_invalid"
		const missing = "image_ppt_draft_not_found"
		const stale = "image_ppt_draft_revision_conflict"
		const large = "image_ppt_draft_too_large"
		request(401, "GET", drafts, "", "")
		request(403, "POST", drafts, "admin", input)
		if got := string(request(200, "GET", drafts, "owner", "")); got != `{"drafts":[]}` {
			t.Fatalf("projects must not appear in drafts: %s", got)
		}
		for _, body := range []string{`{"title":"Draft"}`, `{"title":"Draft","state":null}`, `{"title":"Draft","state":[]}`, `{"title":"Draft","state":42}`, `{"title":" ","state":{}}`, `{"title":"Draft","state":{}} {}`} {
			request(400, "POST", drafts, "owner", body, invalid)
		}
		var first struct {
			ID        string          `json:"id"`
			Title     string          `json:"title"`
			Revision  int64           `json:"revision"`
			UpdatedAt time.Time       `json:"updatedAt"`
			State     json.RawMessage `json:"state"`
		}
		created := request(200, "POST", drafts, "owner", input)
		if err := json.Unmarshal(created, &first); err != nil || first.ID == "" || first.Title != "Original" || first.Revision != 1 || first.UpdatedAt.IsZero() || string(first.State) != `{"original":"data:application/pdf;base64,AAEC","pages":[1]}` {
			t.Fatalf("invalid created draft: %s (%v)", created, err)
		}
		draftPath := drafts + "/" + first.ID
		if got := string(request(200, "GET", draftPath, "owner", "")); got != string(created) {
			t.Fatalf("draft failed to round-trip: %s", got)
		}
		if got := string(request(200, "GET", drafts, "reader", "")); got != `{"drafts":[]}` {
			t.Fatalf("foreign list is not empty: %s", got)
		}
		request(404, "GET", draftPath, "reader", "", missing)
		request(404, "PUT", draftPath, "reader", update, missing)
		request(404, "DELETE", draftPath+"?revision=1", "reader", "", missing)
		request(404, "GET", projects+"/"+first.ID, "owner", "")
		request(404, "GET", drafts+"/"+project.ID, "owner", "", missing)
		request(200, "PUT", activation, "owner", `{"enabled":false}`)
		request(403, "GET", draftPath, "owner", "")
		request(200, "PUT", activation, "owner", `{"enabled":true}`)
		request(200, "PUT", availability, "admin", `{"available":false}`)
		request(403, "DELETE", draftPath+"?revision=1", "owner", "")
		request(200, "PUT", availability, "admin", `{"available":true}`)
		request(400, "PUT", draftPath, "owner", input, invalid)
		for _, query := range []string{"", "?revision=0", "?revision=1&revision=1", "?revision=1.0"} {
			request(400, "DELETE", draftPath+query, "owner", "", invalid)
		}
		const max = service.ImagePPTCreationDraftStateMaxBytes
		largeBody := func(n int) string { return `{"title":"Large","state":{"doc":"` + strings.Repeat("a", n-10) + `"}}` }
		request(413, "POST", drafts, "owner", largeBody(max+1), large)
		request(413, "POST", drafts, "owner", largeBody(max+8192), large)
		request(413, "POST", drafts, "owner", input+strings.Repeat(" ", 8192+max), large)
		request(200, "POST", drafts, "owner", largeBody(max))
		updated := request(200, "PUT", draftPath, "owner", update)
		if !strings.Contains(string(updated), `"revision":2`) || !strings.Contains(string(updated), `"state":{"value":2}`) {
			t.Fatalf("updated draft: %s", updated)
		}
		request(409, "PUT", draftPath, "owner", update, stale)
		request(409, "DELETE", draftPath+"?revision=1", "owner", "", stale)
		if got := string(request(200, "GET", draftPath, "owner", "")); got != string(updated) {
			t.Fatalf("stale writes changed the draft: %s", got)
		}
		for i := 2; i < 20; i++ {
			request(200, "POST", drafts, "owner", input)
		}
		request(409, "POST", drafts, "owner", input, "image_ppt_draft_limit_reached")
		var list struct {
			Drafts []map[string]json.RawMessage `json:"drafts"`
		}
		if err := json.Unmarshal(request(200, "GET", drafts, "owner", ""), &list); err != nil || len(list.Drafts) != 20 {
			t.Fatalf("owner draft count=%d error=%v", len(list.Drafts), err)
		}
		for _, entry := range list.Drafts {
			if len(entry) != 4 || entry["state"] != nil || entry["updatedAt"] == nil {
				t.Fatalf("unexpected draft summary: %v", entry)
			}
		}
		request(200, "POST", drafts, "reader", input)
		if got := string(request(200, "DELETE", draftPath+"?revision=2", "owner", "")); got != `{"deleted":true}` {
			t.Fatalf("invalid deletion response: %s", got)
		}
		request(404, "GET", draftPath, "owner", "", missing)
		request(200, "POST", drafts, "owner", input)
	})
}
