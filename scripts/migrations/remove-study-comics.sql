-- Run once per backed-up account database after retiring all old servers.
DO $retire$
BEGIN
  IF current_database() !~ '^pdfit_a_[0-9a-f]{40}$' OR to_regclass('public.books') IS NULL THEN
    RAISE EXCEPTION 'Expected a PDFit account database';
  END IF;
  SET LOCAL lock_timeout = '5s';
  DROP TABLE IF EXISTS
    public.study_comic_tasks,
    public.study_comic_jobs,
    public.study_comicai_jobs,
    public.study_comic_batch_history,
    public.study_comic_batch,
    public.study_comic_pages,
    public.study_comics,
    public.study_episode_generations,
    public.study_education_episodes,
    public.study_education_sets,
    public.study_character_photos,
    public.study_characters,
    public.study_education
  RESTRICT;
END
$retire$;
