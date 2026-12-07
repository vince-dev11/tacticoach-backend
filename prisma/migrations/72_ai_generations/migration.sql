-- DRILLGEN-2 (1 Dec 2026): one row per AI drill generation call — what it
-- cost and how it went. No prompt text and no player names are stored: only
-- the language, the model, the tokens, the cost and the check codes.
CREATE TABLE `ai_generations` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `user_id` INTEGER NOT NULL,
  `provider` VARCHAR(16) NOT NULL,
  `model` VARCHAR(64) NOT NULL,
  `prompt_version` VARCHAR(24) NOT NULL,
  `lang` VARCHAR(8) NOT NULL,
  `status` VARCHAR(12) NOT NULL,
  `repair` BOOLEAN NOT NULL DEFAULT false,
  `tokens_in` INTEGER NOT NULL DEFAULT 0,
  `tokens_cached` INTEGER NOT NULL DEFAULT 0,
  `tokens_cache_write` INTEGER NOT NULL DEFAULT 0,
  `tokens_out` INTEGER NOT NULL DEFAULT 0,
  `cost_micro_usd` INTEGER NULL,
  `ms` INTEGER NOT NULL DEFAULT 0,
  `issues` VARCHAR(500) NULL,
  `outcome` VARCHAR(12) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `ai_generations_user_id_created_at_idx`(`user_id`, `created_at`),
  INDEX `ai_generations_created_at_idx`(`created_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `ai_generations_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
