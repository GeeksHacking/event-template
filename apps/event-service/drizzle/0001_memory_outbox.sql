CREATE TABLE `memory_outbox` (
	`operation_id` varchar(36) NOT NULL,
	`environment` varchar(64) NOT NULL,
	`event_id` varchar(64) NOT NULL,
	`release_id` varchar(64) NOT NULL,
	`station_id` varchar(64) NOT NULL,
	`client_tap_id` varchar(128) NOT NULL,
	`evidence_ref` varchar(128),
	`grant` json NOT NULL,
	`state` enum('unverified','pending','inactive','delivered','held','rejected') NOT NULL,
	`attempts` int NOT NULL DEFAULT 0,
	`due_at` varchar(24) NOT NULL,
	`receipt_id` varchar(36),
	CONSTRAINT `memory_outbox_operation_id` PRIMARY KEY(`operation_id`),
	CONSTRAINT `memory_tap` UNIQUE(`environment`,`event_id`,`station_id`,`client_tap_id`),
	CONSTRAINT `memory_evidence` UNIQUE(`environment`,`event_id`,`evidence_ref`)
);
--> statement-breakpoint
CREATE INDEX `memory_due` ON `memory_outbox` (`environment`,`event_id`,`state`,`due_at`);