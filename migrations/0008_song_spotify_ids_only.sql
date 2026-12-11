ALTER TABLE `song` DROP COLUMN `album_title`;--> statement-breakpoint
ALTER TABLE `song` DROP COLUMN `album_image`;--> statement-breakpoint
ALTER TABLE `song` DROP COLUMN `album_year`;--> statement-breakpoint
ALTER TABLE `song` ADD `origin` text;--> statement-breakpoint
ALTER TABLE `song` ADD `resolution` text;--> statement-breakpoint
ALTER TABLE `song` ADD `reason` text;--> statement-breakpoint
ALTER TABLE `song` ADD `evidence` text;