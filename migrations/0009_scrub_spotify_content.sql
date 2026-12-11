-- Drafts and generation state stored before they kept only Spotify ids. A
-- row is rewritten only when one of its songs holds a Spotify field, an ISRC
-- or familiarity, so a second run finds nothing to change. Each song keeps
-- only the persisted song shape's fields (src/lib/persisted-song.ts), in the
-- form the code before it also reads, in case a release rolls back: an absent
-- field is left out rather than null, and the resolution keeps a null ISRC.
UPDATE `playlist_draft`
SET `contents` = json_set(`contents`, '$.songs', (
	SELECT json_group_array(json((
		SELECT json_group_object(
			`field`.`key`,
			CASE WHEN `field`.`type` IN ('object', 'array') THEN json(`field`.`value`) ELSE `field`.`value` END
			ORDER BY `field`.`id`
		)
		FROM json_each(json_object(
			'id', `song`.`value` -> '$.id',
			'order', `song`.`value` -> '$.order',
			'artist', `song`.`value` -> '$.artist',
			'title', `song`.`value` -> '$.title',
			'songId', `song`.`value` -> '$.songId',
			'origin', `song`.`value` -> '$.origin',
			'resolution', CASE WHEN json_type(`song`.`value`, '$.resolution') = 'object' THEN json_patch(
				json_object(
					'tier', `song`.`value` -> '$.resolution.tier',
					'drift', `song`.`value` -> '$.resolution.drift',
					'isrc', NULL
				),
				json_object('attempt', `song`.`value` -> '$.resolution.attempt')
			) END,
			'reason', `song`.`value` -> '$.reason',
			'evidence', `song`.`value` -> '$.evidence'
		)) AS `field`
		WHERE `field`.`type` <> 'null' OR `field`.`key` = 'songId'
	)) ORDER BY `song`.`key`)
	FROM json_each(`playlist_draft`.`contents`, '$.songs') AS `song`
))
WHERE EXISTS (
	SELECT 1 FROM json_each(`playlist_draft`.`contents`, '$.songs') AS `song`
	WHERE json_type(`song`.`value`, '$.albumImage') <> 'null'
		OR json_type(`song`.`value`, '$.albumTitle') <> 'null'
		OR json_type(`song`.`value`, '$.albumYear') <> 'null'
		OR json_type(`song`.`value`, '$.spotifyRecording') <> 'null'
		OR json_type(`song`.`value`, '$.resolution.isrc') <> 'null'
		OR json_type(`song`.`value`, '$.familiarity') <> 'null'
);
--> statement-breakpoint
UPDATE `playlist_generation`
SET `state` = json_set(`state`, '$.songs', (
	SELECT json_group_array(json((
		SELECT json_group_object(
			`field`.`key`,
			CASE WHEN `field`.`type` IN ('object', 'array') THEN json(`field`.`value`) ELSE `field`.`value` END
			ORDER BY `field`.`id`
		)
		FROM json_each(json_object(
			'id', `song`.`value` -> '$.id',
			'order', `song`.`value` -> '$.order',
			'artist', `song`.`value` -> '$.artist',
			'title', `song`.`value` -> '$.title',
			'songId', `song`.`value` -> '$.songId',
			'origin', `song`.`value` -> '$.origin',
			'resolution', CASE WHEN json_type(`song`.`value`, '$.resolution') = 'object' THEN json_patch(
				json_object(
					'tier', `song`.`value` -> '$.resolution.tier',
					'drift', `song`.`value` -> '$.resolution.drift',
					'isrc', NULL
				),
				json_object('attempt', `song`.`value` -> '$.resolution.attempt')
			) END,
			'reason', `song`.`value` -> '$.reason',
			'evidence', `song`.`value` -> '$.evidence'
		)) AS `field`
		WHERE `field`.`type` <> 'null' OR `field`.`key` = 'songId'
	)) ORDER BY `song`.`key`)
	FROM json_each(`playlist_generation`.`state`, '$.songs') AS `song`
))
WHERE EXISTS (
	SELECT 1 FROM json_each(`playlist_generation`.`state`, '$.songs') AS `song`
	WHERE json_type(`song`.`value`, '$.albumImage') <> 'null'
		OR json_type(`song`.`value`, '$.albumTitle') <> 'null'
		OR json_type(`song`.`value`, '$.albumYear') <> 'null'
		OR json_type(`song`.`value`, '$.spotifyRecording') <> 'null'
		OR json_type(`song`.`value`, '$.resolution.isrc') <> 'null'
		OR json_type(`song`.`value`, '$.familiarity') <> 'null'
);
--> statement-breakpoint
-- The album columns stay until the code that still reads them is retired, so
-- a rollback keeps working; emptying them removes the copy.
UPDATE `song`
SET `album_title` = NULL, `album_image` = NULL, `album_year` = NULL
WHERE `album_title` IS NOT NULL
	OR `album_image` IS NOT NULL
	OR `album_year` IS NOT NULL;
--> statement-breakpoint
-- The rule RunRepository applies when a generation ends: only the intent,
-- curation and finalization outputs hold nothing read from Spotify.
UPDATE `generation_checkpoint`
SET `output` = NULL
WHERE `output` IS NOT NULL
	AND `phase` NOT IN ('intent', 'curation', 'finalization')
	AND `run_id` IN (
		SELECT `id` FROM `generation_run`
		WHERE `state` ->> '$.status' IN ('completed', 'failed', 'cancelled')
	);
