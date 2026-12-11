-- Drafts and generation state stored before they kept only Spotify ids. A
-- row is rewritten only when one of its songs holds a Spotify field, an ISRC
-- or familiarity; each song is then rebuilt in the persisted song shape
-- (src/lib/persisted-song.ts), so a second run finds nothing to change.
UPDATE `playlist_draft`
SET `contents` = json_set(`contents`, '$.songs', (
	SELECT json_group_array(json(json_object(
		'id', `song`.`value` -> '$.id',
		'order', `song`.`value` -> '$.order',
		'artist', `song`.`value` -> '$.artist',
		'title', `song`.`value` -> '$.title',
		'songId', `song`.`value` -> '$.songId',
		'origin', `song`.`value` -> '$.origin',
		'resolution', CASE WHEN json_type(`song`.`value`, '$.resolution') = 'object' THEN json_patch(
			json_object(
				'tier', `song`.`value` -> '$.resolution.tier',
				'drift', `song`.`value` -> '$.resolution.drift'
			),
			json_object('attempt', `song`.`value` -> '$.resolution.attempt')
		) END,
		'reason', `song`.`value` -> '$.reason',
		'evidence', `song`.`value` -> '$.evidence'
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
	SELECT json_group_array(json(json_object(
		'id', `song`.`value` -> '$.id',
		'order', `song`.`value` -> '$.order',
		'artist', `song`.`value` -> '$.artist',
		'title', `song`.`value` -> '$.title',
		'songId', `song`.`value` -> '$.songId',
		'origin', `song`.`value` -> '$.origin',
		'resolution', CASE WHEN json_type(`song`.`value`, '$.resolution') = 'object' THEN json_patch(
			json_object(
				'tier', `song`.`value` -> '$.resolution.tier',
				'drift', `song`.`value` -> '$.resolution.drift'
			),
			json_object('attempt', `song`.`value` -> '$.resolution.attempt')
		) END,
		'reason', `song`.`value` -> '$.reason',
		'evidence', `song`.`value` -> '$.evidence'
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
