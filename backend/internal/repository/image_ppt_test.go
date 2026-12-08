package repository

import (
	"errors"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	_ "modernc.org/sqlite"
	"yingce/backend/internal/model"
)

func imagePPTDocumentTestRepo(t *testing.T) (*Repository, *gorm.DB) {
	t.Helper()
	db, err := gorm.Open(sqlite.New(sqlite.Config{DriverName: "sqlite", DSN: "file:" + newRepositoryID() + "?mode=memory&cache=shared"}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.Exec("PRAGMA foreign_keys = ON").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Resource{}, &model.ImagePPTProject{}, &model.ImagePPTVersion{}, &model.ImagePPTQuote{}, &model.ImagePPTGeneration{}, &model.ImagePPTResourceRef{}, &model.ImagePPTExportSnapshot{}); err != nil {
		t.Fatal(err)
	}
	return New(db), db
}

func TestImagePPTResourceRefsOwnershipRollbackAndDeleteGuard(t *testing.T) {
	repo, db := imagePPTDocumentTestRepo(t)
	if err := db.Create(&model.ImagePPTProject{ID: "p", UserID: "owner", Revision: 1, Title: "title"}).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range []model.Resource{{ID: "own", UserID: "owner", Kind: "image", Status: "ready"}, {ID: "foreign", UserID: "other", Kind: "image", Status: "ready"}} {
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.MutateImagePPT("other", "p", func(*model.ImagePPTProject, *Repository) error { t.Fatal("foreign callback ran"); return nil }); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("ownership: %v", err)
	}
	if err := repo.MutateImagePPT("owner", "p", func(_ *model.ImagePPTProject, tx *Repository) error {
		return tx.SetImagePPTResourceRefs("owner", "p", "document", []string{"own", "own"})
	}); err != nil {
		t.Fatal(err)
	}
	if err := repo.RequireNoImagePPTResourceReferences([]string{"own"}); !errors.Is(err, ErrAdminResourceStillReferenced) {
		t.Fatalf("missing deletion guard: %v", err)
	}
	if err := repo.RequireNoImagePPTResourceReferences([]string{"foreign"}); err != nil {
		t.Fatal(err)
	}
	if err := repo.DeleteResource("owner", "own"); !errors.Is(err, ErrAdminResourceStillReferenced) {
		t.Fatalf("raw resource delete bypassed project references: %v", err)
	}
	if err := repo.MutateImagePPT("owner", "p", func(row *model.ImagePPTProject, tx *Repository) error {
		row.Revision = 2
		if err := tx.Save(row); err != nil {
			return err
		}
		return tx.SetImagePPTResourceRefs("owner", "p", "document", []string{"foreign"})
	}); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("foreign resource accepted: %v", err)
	}
	var project model.ImagePPTProject
	if err := db.First(&project, "id = ?", "p").Error; err != nil {
		t.Fatal(err)
	}
	if project.Revision != 1 {
		t.Fatal("document revision persisted after reference failure")
	}
	refs, err := repo.ImagePPTResourceReferences("owner", []string{"own"})
	if err != nil || len(refs) != 1 {
		t.Fatalf("original refs not rolled back: %v %+v", err, refs)
	}
	if err := db.Delete(&model.Resource{}, "id = ?", "own").Error; err == nil {
		t.Fatal("raw deletion bypassed FK")
	}
}

func TestImagePPTVersionsAreInsertOnlyAndStoredBytesIncludeSnapshots(t *testing.T) {
	repo, db := imagePPTDocumentTestRepo(t)
	row := model.ImagePPTVersion{ID: "v1", UserID: "owner", ProjectID: "p", GenerationID: "g1", ResourceID: "r1", InputHash: "original"}
	if err := repo.InsertImagePPTVersion(&row); err != nil {
		t.Fatal(err)
	}
	row.ID = "attempted-replacement"
	row.InputHash = "replacement"
	if err := repo.InsertImagePPTVersion(&row); err != nil {
		t.Fatal(err)
	}
	versions, err := repo.ImagePPTVersions("owner", "p")
	if err != nil || len(versions) != 1 || versions[0].InputHash != "original" || versions[0].ID != "v1" {
		t.Fatalf("version changed: %v %+v", err, versions)
	}
	if err := db.Create(&model.ImagePPTExportSnapshot{ID: "snapshot", UserID: "owner", ProjectID: "p", ManifestJSON: "immutable"}).Error; err != nil {
		t.Fatal(err)
	}
	usage, err := repo.ImagePPTStoredBytes("owner")
	if err != nil || usage < 1024+int64(len("immutable")) {
		t.Fatalf("snapshot bytes unaccounted: %d %v", usage, err)
	}
	foreign, err := repo.ImagePPTStoredBytes("other")
	if err != nil || foreign != 0 {
		t.Fatalf("storage ownership: %d %v", foreign, err)
	}
}
