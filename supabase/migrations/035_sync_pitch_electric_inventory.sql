-- Keep category / max_amperage aligned with the electric flag.
-- Older pitch-map saves updated electric + zone_slug only, leaving stale 0A /
-- sem_eletricidade inventory that hid pitches from online booking and the
-- operational plan (e.g. F4 marked electric but still max_amperage = 0).

UPDATE pitch_map_spots
SET
  category = CASE
    WHEN electric THEN CASE
      WHEN category IS NULL OR category = 'sem_eletricidade' THEN 'standard'
      ELSE category
    END
    ELSE 'sem_eletricidade'
  END,
  max_amperage = CASE
    WHEN electric THEN CASE
      WHEN COALESCE(max_amperage, 0) > 0 THEN max_amperage
      ELSE 16
    END
    ELSE 0
  END,
  zone_slug = CASE
    WHEN electric THEN 'com-eletricidade'
    ELSE 'sem-eletricidade'
  END
WHERE
  (electric = true AND (COALESCE(max_amperage, 0) = 0 OR category = 'sem_eletricidade' OR zone_slug IS DISTINCT FROM 'com-eletricidade'))
  OR (electric = false AND (COALESCE(max_amperage, 0) > 0 OR category IS DISTINCT FROM 'sem_eletricidade' OR zone_slug IS DISTINCT FROM 'sem-eletricidade'));

-- Refresh pricing-zone capacity from map inventory.
UPDATE zones z
SET capacity = GREATEST(counts.n, 1)
FROM (
  SELECT
    CASE WHEN electric THEN 'com-eletricidade' ELSE 'sem-eletricidade' END AS slug,
    COUNT(*)::int AS n
  FROM pitch_map_spots
  GROUP BY 1
) counts
WHERE z.slug = counts.slug;
