package app

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
)

func TestImagePPTCanvasCandidateFirstPublishAndRetry(t *testing.T) {
	s, db, draft := imagePPTOfflineFixture(t)
	project, err := s.CreateImagePPTProject("owner", draft)
	if err != nil {
		t.Fatal(err)
	}
	page := project.Pages[0]
	req := ImagePPTCanvasCandidateRequest{ExpectedRevision: project.Revision, ExpectedInputHash: page.InputHash, CanvasID: "ppt-" + project.ID, NodeID: "node", ResourceID: "image"}
	resource := model.Resource{ID: req.ResourceID, UserID: "owner", Kind: "image", Status: "ready", Width: 1600, Height: 900}
	canvas := model.CanvasProject{ID: req.CanvasID, UserID: "owner", PayloadJSON: `{"nodes":[{"id":"node","type":"image","metadata":{"storageKey":"resource:image"}}]}`}
	for _, row := range []any{&resource, &canvas} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	result, err := s.CreateImagePPTCanvasCandidate("owner", project.ID, page.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	published := result.Project.Pages[0]
	if result.VersionID == "" || result.Project.Revision != project.Revision || !result.Project.UpdatedAt.Equal(project.UpdatedAt) || published.Revision != page.Revision || published.AdoptedVersionID != "" || len(published.Versions) != 1 || len(result.Project.Generations) != 0 {
		t.Fatalf("unexpected first publication: %+v", result.Project)
	}
	version := published.Versions[0]
	if version.ID != result.VersionID || version.ResourceID != resource.ID || version.Width != resource.Width || version.Height != resource.Height || version.InputHash != page.InputHash || version.Stale || version.Adopted || version.CanvasSource == nil || *version.CanvasSource != (ImagePPTCanvasSource{CanvasID: req.CanvasID, NodeID: req.NodeID}) {
		t.Fatalf("incorrect candidate: %+v", version)
	}
	retry, err := s.CreateImagePPTCanvasCandidate("owner", project.ID, page.ID, req)
	if err != nil || retry.VersionID != result.VersionID || len(retry.Project.Pages[0].Versions) != 1 {
		t.Fatalf("retry=%+v, err=%v", retry, err)
	}
	if err := db.Delete(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	detail, err := s.ImagePPTProjectDetail("owner", project.ID)
	if err != nil || detail.Pages[0].Versions[0].CanvasSource == nil || *detail.Pages[0].Versions[0].CanvasSource != *version.CanvasSource {
		t.Fatalf("canvas source did not survive canvas deletion: %+v, %v", detail, err)
	}
	refs, err := s.repo.ImagePPTResourceReferences("owner", []string{resource.ID})
	if err != nil || len(refs) != 1 || refs[0].ID != project.ID || refs[0].ResourceID != resource.ID {
		t.Fatalf("expected project resource protection: refs=%v err=%v", refs, err)
	}
	if err := db.Delete(&resource).Error; err == nil {
		t.Fatal("resource deletion bypassed the PPT reference")
	}
	if err := s.DeleteImagePPTProject("owner", project.ID, project.Revision); err != nil {
		t.Fatal(err)
	}
	if err := db.Delete(&resource).Error; err != nil {
		t.Fatalf("project deletion did not release resource: %v", err)
	}
}

func TestImagePPTCanvasCandidateRejectsInvalidAdmission(t *testing.T) {
	for _, tc := range []struct {
		name, reason, owner, canvasOwner, resourceOwner, nodeType, storageKey, kind, status string
		width, want                                                                         int
		change                                                                              func(*ImagePPTCanvasCandidateRequest, *string)
	}{
		{name: "foreign project", owner: "other", want: 404},
		{name: "foreign canvas", canvasOwner: "other", want: 404},
		{name: "foreign resource", resourceOwner: "other", want: 404},
		{name: "unknown page", want: 404, change: func(_ *ImagePPTCanvasCandidateRequest, page *string) { *page = "missing" }},
		{name: "unsaved node", want: 404, change: func(req *ImagePPTCanvasCandidateRequest, _ *string) { req.NodeID = "missing" }},
		{name: "stale revision", want: 409, reason: "image_ppt_revision_conflict", change: func(req *ImagePPTCanvasCandidateRequest, _ *string) { req.ExpectedRevision++ }},
		{name: "stale fingerprint", want: 409, reason: "image_ppt_candidate_outdated", change: func(req *ImagePPTCanvasCandidateRequest, _ *string) { req.ExpectedInputHash = strings.Repeat("0", 64) }},
		{name: "non-deterministic canvas", want: 400, change: func(req *ImagePPTCanvasCandidateRequest, _ *string) { req.CanvasID = "other-canvas" }},
		{name: "non-image node", nodeType: "text", want: 409, reason: "image_ppt_canvas_node_mismatch"},
		{name: "different image", storageKey: "resource:other", want: 409, reason: "image_ppt_canvas_node_mismatch"},
		{name: "local image", storageKey: "local-image", want: 409, reason: "image_ppt_canvas_node_mismatch"},
		{name: "non-image resource", kind: "file", want: 400},
		{name: "unready resource", status: "pending", want: 400},
		{name: "wrong slide ratio", width: 1500, want: 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, db, draft := imagePPTOfflineFixture(t)
			project, err := s.CreateImagePPTProject("owner", draft)
			if err != nil {
				t.Fatal(err)
			}
			pageID := project.Pages[0].ID
			req := ImagePPTCanvasCandidateRequest{ExpectedRevision: project.Revision, ExpectedInputHash: project.Pages[0].InputHash, CanvasID: "ppt-" + project.ID, NodeID: "node", ResourceID: "image"}
			resource := model.Resource{ID: req.ResourceID, UserID: firstNonEmpty(tc.resourceOwner, "owner"), Kind: firstNonEmpty(tc.kind, "image"), Status: model.ResourceStatus(firstNonEmpty(tc.status, "ready")), Width: tc.width, Height: 900}
			if resource.Width == 0 {
				resource.Width = 1600
			}
			payload := fmt.Sprintf(`{"nodes":[{"id":"node","type":%q,"metadata":{"storageKey":%q}}]}`, firstNonEmpty(tc.nodeType, "image"), firstNonEmpty(tc.storageKey, "resource:image"))
			canvas := model.CanvasProject{ID: req.CanvasID, UserID: firstNonEmpty(tc.canvasOwner, "owner"), PayloadJSON: payload}
			for _, row := range []any{&resource, &canvas} {
				if err := db.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			if tc.change != nil {
				tc.change(&req, &pageID)
			}
			_, err = s.CreateImagePPTCanvasCandidate(firstNonEmpty(tc.owner, "owner"), project.ID, pageID, req)
			var appErr *kernel.AppError
			if !errors.As(err, &appErr) || appErr.Status != tc.want || (tc.reason != "" && string(appErr.Reason) != tc.reason) {
				t.Fatalf("want %d %s, got %v", tc.want, tc.reason, err)
			}
			for _, entity := range []any{&model.ImagePPTVersion{}, &model.ImagePPTResourceRef{}} {
				var count int64
				if err := db.Model(entity).Count(&count).Error; err != nil || count != 0 {
					t.Fatalf("failed admission persisted %T: count=%d err=%v", entity, count, err)
				}
			}
		})
	}
}

func TestImagePPTCanvasCandidateAspectTolerance(t *testing.T) {
	for _, tc := range []struct {
		aspect        string
		width, height int
		matches       bool
	}{
		{"16:9", 1584, 900, true}, {"16:9", 1616, 900, true},
		{"16:9", 1583, 900, false}, {"16:9", 1617, 900, false},
		{"4:3", 800, 600, true}, {"9:16", 900, 1600, true},
		{"9:16", 1600, 900, false}, {"16:9", 0, 900, false},
	} {
		if got := imagePPTCanvasCandidateAspectMatches(tc.aspect, tc.width, tc.height); got != tc.matches {
			t.Errorf("%s vs %dx%d: got %v, want %v", tc.aspect, tc.width, tc.height, got, tc.matches)
		}
	}
}
