-- Both push updates filter processing rows before checking the operation ID.
-- Completed history must not contribute to the cost of the next push.
CREATE INDEX annotation_sync_operations_processing_idx
  ON annotation_sync_operations(op_id) WHERE status = 'processing';
