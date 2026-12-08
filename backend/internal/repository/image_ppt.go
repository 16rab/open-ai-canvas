package repository

import (
	"sort"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

const ImagePPTResourceReferenceKind = "图片演示文稿"

func (r *Repository) ImagePPTProjects(userID string) ([]model.ImagePPTProject, error) {
	rows := []model.ImagePPTProject{}
	err := r.db.Where("user_id = ?", userID).Order("updated_at DESC, id").Find(&rows).Error
	return rows, err
}

// The no-op UPDATE provides a write lock on SQLite as well as PostgreSQL.
// All document, quote and admission writes serialize on this owned row.
func (r *Repository) MutateImagePPT(userID, id string, fn func(*model.ImagePPTProject, *Repository) error) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		locked := tx.Model(&model.ImagePPTProject{}).Where("id = ? AND user_id = ?", id, userID).UpdateColumn("revision", gorm.Expr("revision"))
		if locked.Error != nil {
			return locked.Error
		}
		if locked.RowsAffected != 1 {
			return gorm.ErrRecordNotFound
		}
		var row model.ImagePPTProject
		if err := tx.First(&row, "id = ? AND user_id = ?", id, userID).Error; err != nil {
			return err
		}
		return fn(&row, New(tx))
	})
}

// InspectImagePPT keeps all preflight reads in one snapshot without issuing writes.
// PostgreSQL shares the project row lock with other readers and excludes mutations.
func (r *Repository) InspectImagePPT(userID, id string, fn func(*model.ImagePPTProject, *Repository) error) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		query := tx.Where("id = ? AND user_id = ?", id, userID)
		if r.Dialect() == "postgres" {
			query = query.Clauses(clause.Locking{Strength: "SHARE"})
		}
		var row model.ImagePPTProject
		if err := query.First(&row).Error; err != nil {
			return err
		}
		return fn(&row, New(tx))
	})
}

func (r *Repository) ImagePPTProject(userID, id string) (*model.ImagePPTProject, error) {
	var row model.ImagePPTProject
	err := r.db.First(&row, "id = ? AND user_id = ?", id, userID).Error
	return &row, err
}

func (r *Repository) ImagePPTQuote(userID, projectID, id string) (*model.ImagePPTQuote, error) {
	var row model.ImagePPTQuote
	err := r.db.First(&row, "id = ? AND project_id = ? AND user_id = ?", id, projectID, userID).Error
	return &row, err
}
func (r *Repository) ImagePPTGenerationByKey(userID, projectID, key string) (*model.ImagePPTGeneration, error) {
	var row model.ImagePPTGeneration
	err := r.db.First(&row, "user_id = ? AND project_id = ? AND idempotency_key = ?", userID, projectID, key).Error
	return &row, err
}
func (r *Repository) ImagePPTGenerations(userID, projectID string) ([]model.ImagePPTGeneration, error) {
	rows := []model.ImagePPTGeneration{}
	err := r.db.Where("user_id = ? AND project_id = ?", userID, projectID).Order("created_at, id").Find(&rows).Error
	return rows, err
}
func (r *Repository) ImagePPTVersions(userID, projectID string) ([]model.ImagePPTVersion, error) {
	rows := []model.ImagePPTVersion{}
	err := r.db.Where("user_id = ? AND project_id = ?", userID, projectID).Order("created_at, id").Find(&rows).Error
	return rows, err
}
func (r *Repository) InsertImagePPTVersion(row *model.ImagePPTVersion) error {
	return r.db.Clauses(clause.OnConflict{DoNothing: true}).Create(row).Error
}

func (r *Repository) ImagePPTCanvasCandidateID(source model.ImagePPTVersion) (string, error) {
	var row model.ImagePPTVersion
	err := r.db.Select("id").Where("user_id = ? AND project_id = ? AND page_id = ? AND source_canvas_id = ? AND source_node_id = ? AND resource_id = ? AND input_hash = ?", source.UserID, source.ProjectID, source.PageID, source.SourceCanvasID, source.SourceNodeID, source.ResourceID, source.InputHash).Take(&row).Error
	return row.ID, err
}

func (r *Repository) ImagePPTTasks(userID string, ids []string) ([]model.Task, error) {
	rows := []model.Task{}
	if len(ids) == 0 {
		return rows, nil
	}
	err := r.db.Where("user_id = ? AND id IN ?", userID, ids).Find(&rows).Error
	return rows, err
}

func (r *Repository) ImagePPTActiveImagePages(userID, projectID string, pageIDs []string) ([]string, error) {
	pages := []string{}
	if len(pageIDs) == 0 {
		return pages, nil
	}
	err := r.db.Table("image_ppt_generations AS generation").Distinct("generation.page_id").Joins("JOIN tasks AS task ON task.id = generation.task_id AND task.user_id = generation.user_id").Where("generation.user_id = ? AND generation.project_id = ? AND generation.page_id IN ? AND generation.purpose = ? AND task.status IN ?", userID, projectID, pageIDs, "image", []model.TaskStatus{model.TaskStatusQueued, model.TaskStatusRunning}).Pluck("generation.page_id", &pages).Error
	return pages, err
}

// Reference attachment takes exactly the same resource row lock as deletion.
// The FK additionally protects callers that attempt a raw Resource deletion.
func (r *Repository) SetImagePPTResourceRefs(userID, projectID, scope string, ids []string) error {
	return r.setImagePPTResourceRefs(userID, projectID, scope, "image", ids)
}

func (r *Repository) SetImagePPTSourceDocumentRefs(userID, projectID string, ids []string) error {
	return r.setImagePPTResourceRefs(userID, projectID, "source-documents", "file", ids)
}

func (r *Repository) setImagePPTResourceRefs(userID, projectID, scope, kind string, ids []string) error {
	ids = append([]string(nil), ids...)
	sort.Strings(ids)
	unique := []string{}
	for _, id := range ids {
		if id != "" && (len(unique) == 0 || unique[len(unique)-1] != id) {
			unique = append(unique, id)
		}
	}
	if len(unique) > 0 {
		var resources []model.Resource
		query := r.db.Where("user_id = ? AND id IN ? AND status = ? AND kind = ?", userID, unique, "ready", kind).Order("id")
		if kind == "file" {
			query = query.Where("size BETWEEN ? AND ?", 1, 20<<20)
		}
		if r.Dialect() == "postgres" {
			query = query.Clauses(clause.Locking{Strength: "UPDATE"})
		}
		if err := query.Find(&resources).Error; err != nil {
			return err
		}
		if len(resources) != len(unique) {
			return gorm.ErrRecordNotFound
		}
	}
	if err := r.db.Where("project_id = ? AND user_id = ? AND scope = ?", projectID, userID, scope).Delete(&model.ImagePPTResourceRef{}).Error; err != nil {
		return err
	}
	for _, id := range unique {
		if err := r.db.Create(&model.ImagePPTResourceRef{ProjectID: projectID, UserID: userID, Scope: scope, ResourceID: id}).Error; err != nil {
			return err
		}
	}
	return nil
}

func (r *Repository) ImagePPTResourceReferences(userID string, ids []string) ([]ResourceDirectReference, error) {
	result := []ResourceDirectReference{}
	if len(ids) == 0 || !r.db.Migrator().HasTable(&model.ImagePPTResourceRef{}) {
		return result, nil
	}
	var rows []struct {
		ProjectID  string
		ResourceID string
		Title      string
	}
	q := r.db.Table("image_ppt_resource_refs AS ref").Select("DISTINCT ref.project_id, ref.resource_id, p.title").Joins("JOIN image_ppt_projects AS p ON p.id = ref.project_id").Where("ref.resource_id IN ?", ids)
	if userID != "" {
		q = q.Where("ref.user_id = ?", userID)
	}
	if err := q.Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		result = append(result, ResourceDirectReference{Kind: ImagePPTResourceReferenceKind, ID: row.ProjectID, Title: row.Title, ResourceID: row.ResourceID})
	}
	return result, nil
}
func (r *Repository) RequireNoImagePPTResourceReferences(ids []string) error {
	managed, err := r.ImagePPTAssetResourceReferences("", ids)
	if err != nil {
		return err
	}
	if len(managed) > 0 {
		return ErrAdminResourceStillReferenced
	}
	refs, err := r.ImagePPTResourceReferences("", ids)
	if err != nil {
		return err
	}
	if len(refs) > 0 {
		return ErrAdminResourceStillReferenced
	}
	return nil
}

func (r *Repository) DeleteImagePPT(userID, projectID string) error {
	var active int64
	if err := r.db.Model(&model.Task{}).Where("user_id = ? AND id IN (?) AND status IN ?", userID, r.db.Model(&model.ImagePPTGeneration{}).Select("task_id").Where("project_id = ? AND user_id = ?", projectID, userID), []model.TaskStatus{model.TaskStatusQueued, model.TaskStatusRunning}).Count(&active).Error; err != nil {
		return err
	}
	if active > 0 {
		return ErrProjectHasActiveTasks
	}
	for _, entity := range []any{&model.ImagePPTResourceRef{}, &model.ImagePPTExportSnapshot{}, &model.ImagePPTVersion{}, &model.ImagePPTGeneration{}, &model.ImagePPTQuote{}} {
		if err := r.db.Where("user_id = ? AND project_id = ?", userID, projectID).Delete(entity).Error; err != nil {
			return err
		}
	}
	return r.db.Where("user_id = ? AND id = ?", userID, projectID).Delete(&model.ImagePPTProject{}).Error
}

// Completion registration is part of the worker's existing terminal transaction.
// No model execution or provider access occurs here.
func (r *Repository) ImagePPTGenerationForTask(userID, taskID string) (*model.ImagePPTGeneration, error) {
	var row model.ImagePPTGeneration
	if !r.db.Migrator().HasTable(&row) {
		return nil, gorm.ErrRecordNotFound
	}
	err := r.db.First(&row, "user_id = ? AND task_id = ?", userID, taskID).Error
	return &row, err
}

func (r *Repository) ImagePPTStoredBytes(userID string) (int64, error) {
	if !r.db.Migrator().HasTable(&model.ImagePPTProject{}) {
		return 0, nil
	}
	var total int64
	for _, item := range []struct{ table, column string }{{"image_ppt_projects", "document_json"}, {"image_ppt_quotes", "public_json"}, {"image_ppt_generations", "snapshot_json"}, {"image_ppt_export_snapshots", "manifest_json"}} {
		expr := "COALESCE(SUM(length(CAST(COALESCE(" + item.column + ", '') AS BLOB))),0)"
		if r.Dialect() == "postgres" {
			expr = "COALESCE(SUM(octet_length(COALESCE(" + item.column + ", ''))),0)"
		}
		var n int64
		if err := r.db.Table(item.table).Select(expr).Where("user_id = ?", userID).Scan(&n).Error; err != nil {
			return 0, err
		}
		total += n
	}
	// Include fixed metadata as well as variable JSON; prevents unbounded tiny rows.
	for _, entity := range []any{&model.ImagePPTProject{}, &model.ImagePPTQuote{}, &model.ImagePPTGeneration{}, &model.ImagePPTVersion{}, &model.ImagePPTResourceRef{}, &model.ImagePPTExportSnapshot{}} {
		var n int64
		if err := r.db.Model(entity).Where("user_id = ?", userID).Count(&n).Error; err != nil {
			return 0, err
		}
		total += n * 512
	}
	return total, nil
}
