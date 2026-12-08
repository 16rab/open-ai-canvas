package app

import (
	"encoding/json"
	"reflect"
	"testing"

	"yingce/backend/internal/canvas"
	"yingce/backend/internal/model"
)

func TestImagePPTAssetGenericFacadeRejectsRewriteAndRetainsOmittedCatalog(t *testing.T) {
	s, db, project, resource := imagePPTAssetOfflineFixture(t)
	catalog, asset := imagePPTAssetCreateFixture(t, s, project.ID, resource.ID)
	rename := "Metadata rename keeps the generic media contract"
	if _, err := s.UpdateImagePPTAsset("owner", project.ID, asset.ID, ImagePPTUpdateAssetRequest{ExpectedCatalogRevision: catalog.CatalogRevision, Title: &rename}); err != nil {
		t.Fatal(err)
	}
	before, err := s.repo.AssetForUser("owner", asset.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, purge := range []bool{false, true} {
		err := s.deleteUserAssetsWithResources("owner", []string{asset.ID}, purge)
		imagePPTAssertReason(t, err, "image_ppt_asset_managed")
	}
	// Stub only the canvas host quota/activity callbacks, not repository behavior.
	// The PPT lifecycle tests separately exercise its real transactional quota.
	s.canvas = canvas.New(s.repo, canvasHost{})
	var raw map[string]any
	if err := json.Unmarshal([]byte(before.PayloadJSON), &raw); err != nil {
		t.Fatal(err)
	}
	raw["title"] = "Attempted generic rename"
	_, err = s.UpsertUserAsset("owner", json.RawMessage(imagePPTEncode(raw)))
	imagePPTAssertReason(t, err, "image_ppt_asset_managed")
	delete(raw, "imagePpt")
	delete(raw, "imagePptVersions")
	delete(raw, "primaryVersionId")
	raw["id"] = "ordinary-library-image"
	raw["title"] = "Ordinary image"
	ordinary := json.RawMessage(imagePPTEncode(raw))
	if _, err := s.UpsertUserAsset("owner", ordinary); err != nil {
		t.Fatalf("normal facade upsert blocked %v", err)
	}
	if _, err := s.ReplaceUserAssets("owner", AssetsSyncRequest{Assets: []json.RawMessage{ordinary}}); err != nil {
		t.Fatalf("normal facade replacement blocked %v", err)
	}
	after, err := s.repo.AssetForUser("owner", asset.ID)
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatal("old sync client erased or rewrote managed catalog")
	}
	all, err := s.UserAssets("owner")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReplaceUserAssets("owner", AssetsSyncRequest{Assets: all}); err != nil {
		t.Fatalf("unchanged full generic snapshot no longer roundtrips %v", err)
	}
	for i, payload := range all {
		var value map[string]any
		_ = json.Unmarshal(payload, &value)
		if value["id"] == asset.ID {
			value["title"] = "Forbidden replacement"
			all[i] = json.RawMessage(imagePPTEncode(value))
		}
	}
	snapshot := imagePPTAssetOfflineState(t, db)
	_, err = s.ReplaceUserAssets("owner", AssetsSyncRequest{Assets: all})
	imagePPTAssertReason(t, err, "image_ppt_asset_managed")
	if snapshot != imagePPTAssetOfflineState(t, db) {
		t.Fatal("rejected facade replacement partially mutated data")
	}
	if _, err := s.ReplaceUserAssets("owner", AssetsSyncRequest{}); err != nil {
		t.Fatalf("ordinary clear blocked %v", err)
	}
	var remaining []model.Asset
	_ = db.Where("user_id = ?", "owner").Find(&remaining).Error
	if len(remaining) != 1 || remaining[0].ID != asset.ID {
		t.Fatalf("clear did not distinguish managed/ordinary assets %+v", remaining)
	}
}
