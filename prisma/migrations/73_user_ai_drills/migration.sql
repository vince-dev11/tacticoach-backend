-- AI-SWITCH (owner, 19 Dec 2026): AI drills only for users the owner
-- switches on in Admin -> Users. Off for everyone, including existing users.
ALTER TABLE `users` ADD COLUMN `ai_drills` BOOLEAN NOT NULL DEFAULT false;
