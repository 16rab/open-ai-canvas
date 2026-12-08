package repository

// Isolated in-memory persistence tests; no service or worker is constructed.
import (
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	_ "modernc.org/sqlite"
	"yingce/backend/internal/model"
)

func TestImagePPTManagedAssetsProtectVersionsWithoutBlockingOrdinaryLibrary(t *testing.T) {
	db, err := gorm.Open(sqlite.New(sqlite.Config{DriverName: "sqlite", DSN: fmt.Sprintf("file:ppt-assets-%d?mode=memory&cache=shared", time.Now().UnixNano())}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.Asset{}, &model.AssetVersion{}, &model.AssetRepresentation{}, &model.Resource{}, &model.OfficialAssetRecommendation{}, &model.OfficialAsset{}, &model.ShotAssetReference{}, &model.CharacterVoiceBinding{}, &model.ProjectAssetLink{}, &model.ProjectAssetCandidate{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	now := time.Now().UTC()
	managed := model.Asset{ID: ImagePPTAssetIDPrefix + "managed", UserID: "owner", Kind: "image", Category: model.AssetCategoryMaterial, Status: model.AssetVersionStatusConfirmed, Title: "Managed", PrimaryVersionID: "fixed-v1", PayloadJSON: `{"id":"image-ppt-asset:managed","imagePpt":{"schemaVersion":1},"imagePptVersions":[{"id":"fixed-v1","resourceId":"unused-material"}]}`, CreatedAt: now, UpdatedAt: now}
	version := model.AssetVersion{ID: "fixed-v1", AssetID: managed.ID, Version: 1, Status: model.AssetVersionStatusConfirmed, DefinitionJSON: `{"imagePptAssetVersion":1,"resourceId":"unused-material"}`, CreatedAt: now, UpdatedAt: now}
	representation := model.AssetRepresentation{ID: "fixed-representation", AssetVersionID: version.ID, ResourceID: "unused-material", MediaType: "image", Role: "primary", MetadataJSON: "{}", CreatedAt: now}
	for _, row := range []any{&managed, &version, &model.Resource{ID: "unused-material", UserID: "owner", Kind: "image", Status: "ready"}} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Omit("TaskID").Create(&representation).Error; err != nil {
		t.Fatal(err)
	}
	assertManagedUnchanged := func() {
		t.Helper()
		var actual model.Asset
		var v model.AssetVersion
		var rep model.AssetRepresentation
		if err := db.First(&actual, "id = ?", managed.ID).Error; err != nil {
			t.Fatal(err)
		}
		_ = db.First(&v, "id = ?", version.ID).Error
		_ = db.First(&rep, "id = ?", representation.ID).Error
		if !reflect.DeepEqual(managed, actual) || !reflect.DeepEqual(version, v) || !reflect.DeepEqual(representation, rep) {
			t.Fatal("generic library mutation changed a managed row/version/resource binding")
		}
	}
	changed := managed
	changed.Title = "attempted overwrite"
	changed.PrimaryVersionID = "spoof"
	if err := repo.UpsertAsset(&changed); !errors.Is(err, ErrImagePPTAssetManaged) {
		t.Fatalf("upsert guard %v", err)
	}
	if err := repo.UpdateAssetDomain(&changed); !errors.Is(err, ErrImagePPTAssetManaged) {
		t.Fatalf("domain guard %v", err)
	}
	if err := repo.CreateAssetVersion(&model.AssetVersion{ID: "spoof", AssetID: managed.ID, Version: 2}); !errors.Is(err, ErrImagePPTAssetManaged) {
		t.Fatalf("version guard %v", err)
	}
	ordinary := model.Asset{ID: "ordinary-a", UserID: "owner", Kind: "text", Title: "Ordinary", PayloadJSON: `{"id":"ordinary-a"}`, CreatedAt: now, UpdatedAt: now}
	if err := repo.UpsertAsset(&ordinary); err != nil {
		t.Fatalf("ordinary create blocked %v", err)
	}
	ordinary.Title = "Ordinary edited"
	if err := repo.UpsertAsset(&ordinary); err != nil {
		t.Fatalf("ordinary update blocked %v", err)
	}
	replacement := ordinary
	replacement.ID = "ordinary-b"
	replacement.PayloadJSON = `{"id":"ordinary-b"}`
	if err := repo.ReplaceAssets("owner", []model.Asset{replacement}); err != nil {
		t.Fatalf("ordinary replacement blocked %v", err)
	}
	if _, err := repo.AssetForUser("owner", ordinary.ID); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatal("ordinary replacement failed to remove old ordinary asset")
	}
	assertManagedUnchanged()
	if err := repo.ReplaceAssets("owner", []model.Asset{managed, replacement}); err != nil {
		t.Fatalf("unchanged managed roundtrip rejected %v", err)
	}
	changed.PayloadJSON = `{"id":"image-ppt-asset:managed","imagePptVersions":[{"id":"fixed-v1","resourceId":"spoof"}]}`
	if err := repo.ReplaceAssets("owner", []model.Asset{changed}); !errors.Is(err, ErrImagePPTAssetManaged) {
		t.Fatalf("explicit rewrite not rejected %v", err)
	}
	if _, err := repo.AssetForUser("owner", replacement.ID); err != nil {
		t.Fatal("rejected replacement partially deleted ordinary asset")
	}
	for _, purge := range []bool{false, true} {
		if err := repo.DeleteAssetsAndResources("owner", []string{managed.ID, replacement.ID}, nil, nil, purge); !errors.Is(err, ErrImagePPTAssetManaged) {
			t.Fatalf("nil-resource deletion bypass %v", err)
		}
	}
	assertManagedUnchanged()
	// Unused versions retain bytes even without any PPT project or page reference.
	if err := repo.RequireNoImagePPTResourceReferences([]string{"unused-material"}); !errors.Is(err, ErrAdminResourceStillReferenced) {
		t.Fatalf("unused material resource unprotected %v", err)
	}
	if err := repo.RequireNoImagePPTResourceReferences([]string{"unrelated-resource"}); err != nil {
		t.Fatalf("unrelated resource blocked %v", err)
	}
	if err := repo.DeleteAssetsAndResources("owner", []string{replacement.ID}, nil, nil, false); err != nil {
		t.Fatalf("ordinary nil-resource delete blocked %v", err)
	}
	if _, err := repo.AssetForUser("owner", replacement.ID); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatal("ordinary delete did not take effect")
	}
	assertManagedUnchanged()
	// Model a legacy archived managed row; normal cleanup must not select it.
	if err := db.Model(&managed).UpdateColumn("status", model.AssetVersionStatusArchived).Error; err != nil {
		t.Fatal(err)
	}
	archived := ordinary
	archived.ID = "ordinary-archived"
	archived.Status = model.AssetVersionStatusArchived
	if err := repo.UpsertAsset(&archived); err != nil {
		t.Fatal(err)
	}
	expired, err := repo.FindExpiredArchivedAssets(now.Add(time.Hour), 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(expired) != 1 || expired[0].ID != archived.ID {
		t.Fatalf("archive cleanup boundary %+v", expired)
	}
	if err := repo.ReplaceAssets("owner", nil); err != nil {
		t.Fatalf("ordinary clear blocked %v", err)
	}
	remaining, err := repo.Assets("owner")
	if err != nil || len(remaining) != 1 || remaining[0].ID != managed.ID {
		t.Fatalf("clear removed catalog or retained ordinary assets %+v %v", remaining, err)
	}
}

func TestImagePPTManagedAssetLinkRejectsEveryWrittenIdentityAndPreservesOrdinaryLinks(t *testing.T) {
	db, err := gorm.Open(sqlite.New(sqlite.Config{DriverName: "sqlite", DSN: fmt.Sprintf("file:ppt-asset-link-%d?mode=memory&cache=shared", time.Now().UnixNano())}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.Asset{}, &model.AssetVersion{}, &model.Project{}, &model.ProjectAssetLink{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	now := time.Now().UTC()
	project := model.Project{ID: "ordinary-project", UserID: "owner", Name: "Offline short drama", Revision: 7, CreatedAt: now, UpdatedAt: now}
	managed := model.Asset{ID: ImagePPTAssetIDPrefix + "link-protected", UserID: "owner", Kind: "image", Category: model.AssetCategoryMaterial, Status: model.AssetVersionStatusConfirmed, Title: "PPT catalog", PrimaryVersionID: "pinned-v1", PayloadJSON: `{"imagePpt":{"schemaVersion":1}}`, CreatedAt: now, UpdatedAt: now}
	fixed := model.AssetVersion{ID: "pinned-v1", AssetID: managed.ID, Version: 1, Status: model.AssetVersionStatusConfirmed, DefinitionJSON: `{"imagePptAssetVersion":1,"resourceId":"fixed-resource"}`, CreatedAt: now, UpdatedAt: now}
	ordinary := model.Asset{ID: "ordinary-link-source", UserID: "owner", Kind: "image", Category: model.AssetCategoryMaterial, Status: model.AssetVersionStatusConfirmed, Title: "Ordinary image", PayloadJSON: "{}", CreatedAt: now, UpdatedAt: now}
	for _, row := range []any{&project, &managed, &fixed, &ordinary} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	type snapshot struct {
		Assets   []model.Asset
		Versions []model.AssetVersion
		Links    []model.ProjectAssetLink
		Projects []model.Project
	}
	state := func() snapshot {
		t.Helper()
		var value snapshot
		for _, rows := range []any{&value.Assets, &value.Versions, &value.Links, &value.Projects} {
			if err := db.Order("id").Find(rows).Error; err != nil {
				t.Fatal(err)
			}
		}
		return value
	}
	before := state()
	changed := managed
	changed.Category = model.AssetCategoryCharacter
	changed.PrimaryVersionID = "overwritten"
	changed.UpdatedAt = now.Add(time.Hour)
	cases := []struct {
		name        string
		asset       *model.Asset
		version     *model.AssetVersion
		linkAssetID string
		want        error
	}{
		{"managed asset", &changed, nil, managed.ID, ErrImagePPTAssetManaged},
		{"managed link with ordinary asset", &ordinary, nil, managed.ID, ErrImagePPTAssetManaged},
		{"managed version with ordinary asset", &ordinary, &model.AssetVersion{ID: "attempted-version", AssetID: managed.ID, Version: 2}, ordinary.ID, ErrImagePPTAssetManaged},
		{"ordinary link mismatch", &ordinary, nil, "other-ordinary", gorm.ErrInvalidData},
		{"ordinary version mismatch", &ordinary, &model.AssetVersion{ID: "wrong-ordinary-version", AssetID: "other-ordinary", Version: 1}, ordinary.ID, gorm.ErrInvalidData},
		{"nil asset", nil, nil, ordinary.ID, gorm.ErrInvalidData},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			link := model.ProjectAssetLink{ID: fmt.Sprintf("rejected-link-%d", i), ProjectID: project.ID, AssetID: tc.linkAssetID, CreatedAt: now}
			created, err := repo.LinkProjectAsset(tc.asset, tc.version, &link)
			if created || !errors.Is(err, tc.want) {
				t.Fatalf("unexpected result created=%v err=%v", created, err)
			}
			if !reflect.DeepEqual(before, state()) {
				t.Fatal("rejected generic link left asset/version/link/project revision changes")
			}
		})
	}
	if created, err := repo.LinkProjectAsset(&ordinary, nil, nil); created || !errors.Is(err, gorm.ErrInvalidData) {
		t.Fatalf("nil link guard %v %v", created, err)
	}
	if !reflect.DeepEqual(before, state()) {
		t.Fatal("nil link changed data")
	}
	// Existing ordinary assets still link and retry idempotently.
	link := model.ProjectAssetLink{ID: "ordinary-link", ProjectID: project.ID, AssetID: ordinary.ID, CreatedAt: now}
	if created, err := repo.LinkProjectAsset(&ordinary, nil, &link); err != nil || !created {
		t.Fatalf("ordinary existing link blocked %v %v", created, err)
	}
	if created, err := repo.LinkProjectAsset(&ordinary, nil, &link); err != nil || created {
		t.Fatalf("ordinary link retry changed behavior %v %v", created, err)
	}
	var current model.Project
	if err := db.First(&current, "id = ?", project.ID).Error; err != nil {
		t.Fatal(err)
	}
	if current.Revision != 8 {
		t.Fatalf("ordinary link revision %d", current.Revision)
	}
	// The first-upload path must still atomically create its ordinary first version.
	fresh := ordinary
	fresh.ID = "ordinary-first-upload"
	fresh.PrimaryVersionID = "ordinary-first-version"
	freshVersion := model.AssetVersion{ID: fresh.PrimaryVersionID, AssetID: fresh.ID, Version: 1, Status: model.AssetVersionStatusConfirmed, DefinitionJSON: "{}", CreatedAt: now, UpdatedAt: now}
	freshLink := model.ProjectAssetLink{ID: "ordinary-first-link", ProjectID: project.ID, AssetID: fresh.ID, CreatedAt: now}
	if created, err := repo.LinkProjectAsset(&fresh, &freshVersion, &freshLink); err != nil || !created {
		t.Fatalf("ordinary initial version link blocked %v %v", created, err)
	}
	if _, err := repo.AssetForUser("owner", fresh.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.AssetVersion(freshVersion.ID); err != nil {
		t.Fatal(err)
	}
	var actual model.Asset
	var actualVersion model.AssetVersion
	_ = db.First(&actual, "id = ?", managed.ID).Error
	_ = db.First(&actualVersion, "id = ?", fixed.ID).Error
	if !reflect.DeepEqual(managed, actual) || !reflect.DeepEqual(fixed, actualVersion) {
		t.Fatal("ordinary link rewrote PPT catalog")
	}
	var count int64
	_ = db.Model(&model.ProjectAssetLink{}).Where("asset_id = ?", managed.ID).Count(&count).Error
	if count != 0 {
		t.Fatal("PPT catalog acquired a short-drama link")
	}
}
