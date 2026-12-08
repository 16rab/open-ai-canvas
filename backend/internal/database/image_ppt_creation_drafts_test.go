package database_test

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"

	"gorm.io/gorm"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestImagePPTCreationDraftMigrationAndQuota(t *testing.T) {
	for _, driver := range []string{"sqlite", "postgres"} {
		t.Run(driver, func(t *testing.T) {
			if driver == "postgres" && strings.TrimSpace(os.Getenv("CANVAS_TEST_POSTGRES_DSN")) == "" {
				t.Skip("CANVAS_TEST_POSTGRES_DSN is not configured")
			}
			var db *gorm.DB
			if driver == "postgres" {
				db = arkBindingTestDB(t, driver)
			} else {
				// Use the normal SQLite WAL/busy timeout when exercising concurrent writes.
				var err error
				db, err = database.Open(database.Config{Driver: driver, DataDir: t.TempDir()})
				if err != nil {
					t.Fatal(err)
				}
				closeArkBindingTestDB(t, db)
			}
			if err := database.MigrateSchema(db); err != nil {
				t.Fatal(err)
			}
			if err := db.Create(&model.User{ID: "owner", Username: "owner", Email: "owner@example.invalid", Role: model.UserRoleUser, Status: model.UserStatusActive}).Error; err != nil {
				t.Fatal(err)
			}
			project := model.ImagePPTProject{ID: "existing-project", UserID: "owner", Title: "Existing", Revision: 3, DocumentJSON: `{"pages":[]}`}
			if err := db.Create(&project).Error; err != nil {
				t.Fatal(err)
			}
			// Recreate the pre-upgrade schema with its existing project row.
			if err := db.Migrator().DropTable(&model.ImagePPTCreationDraft{}); err != nil {
				t.Fatal(err)
			}
			if err := db.Exec("DELETE FROM schema_migrations WHERE version >= 123").Error; err != nil {
				t.Fatal(err)
			}
			if status, err := database.ReadSchemaStatus(db); err != nil || status.Current != 122 || status.Ready {
				t.Fatalf("pre-upgrade schema=%+v err=%v", status, err)
			}
			if err := database.MigrateSchema(db); err != nil {
				t.Fatal(err)
			}
			if err := database.RequireSchemaVersion(db); err != nil {
				t.Fatal(err)
			}
			if !db.Migrator().HasIndex(&model.ImagePPTCreationDraft{}, "idx_image_ppt_drafts_owner_updated") {
				t.Fatal("missing owner/list index")
			}
			var persisted model.ImagePPTProject
			if err := db.First(&persisted, "id = ?", project.ID).Error; err != nil || persisted.Title != project.Title || persisted.Revision != project.Revision || persisted.DocumentJSON != project.DocumentJSON {
				t.Fatalf("project not preserved: %+v, err=%v", persisted, err)
			}
			repo := repository.New(db)
			const limit = 4
			results := make(chan error, 8)
			start := make(chan struct{})
			var group sync.WaitGroup
			for i := 0; i < cap(results); i++ {
				group.Go(func() {
					<-start
					row := &model.ImagePPTCreationDraft{ID: fmt.Sprintf("draft-%d", i), UserID: "owner", Title: "Draft", StateJSON: `{"v":1}`, Revision: 1}
					results <- repo.CreateImagePPTCreationDraft(row, limit)
				})
			}
			close(start)
			group.Wait()
			close(results)
			created := 0
			for err := range results {
				if err == nil {
					created++
				} else if !errors.Is(err, repository.ErrImagePPTCreationDraftLimit) {
					t.Fatal(err)
				}
			}
			rows, err := repo.ListImagePPTCreationDrafts("owner", limit+1)
			if err != nil || created != limit || len(rows) != limit {
				t.Fatalf("created=%d rows=%d err=%v", created, len(rows), err)
			}
			row := rows[0]
			row.UserID, row.StateJSON = "owner", `{"v":2}`
			after, err := repo.UpdateImagePPTCreationDraft(row, 1)
			if err != nil || after.Revision != 2 || after.StateJSON != row.StateJSON {
				t.Fatalf("updated=%+v err=%v", after, err)
			}
			if err := repo.DeleteImagePPTCreationDraft("owner", row.ID, 1); !errors.Is(err, repository.ErrImagePPTCreationDraftRevision) {
				t.Fatalf("stale delete: %v", err)
			}
			if err := repo.DeleteImagePPTCreationDraft("owner", row.ID, 2); err != nil {
				t.Fatal(err)
			}
		})
	}
}
