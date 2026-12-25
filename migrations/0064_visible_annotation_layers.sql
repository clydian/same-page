-- A reader needs shared slots, their own layers and published personal layers.
-- Private layers belonging to other readers must not grow either public scan.
CREATE INDEX annotation_layers_shared_score ON annotation_layers(score_id, id)
  WHERE kind = 'shared';
CREATE INDEX annotation_layers_published_score ON annotation_layers(score_id, id)
  WHERE kind = 'personal' AND sharing = 1 AND deleted_at IS NULL;
