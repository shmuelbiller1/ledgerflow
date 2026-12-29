-- AI #3 (#1620): SF-57 search folds every alphabet, not only Latin and Hebrew; SF-58 removes the
-- default browser write grants from leads and deals. Safe to run twice.

-- Lowercase every letter, keep the Latin diacritic folding, drop combining points and punctuation.
create or replace function public.lf_search_fold(p_text text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select btrim(regexp_replace(
    regexp_replace(
      translate(
        lower(coalesce(p_text, '')),
        'áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
        'aaaaaaeeeeiiiiooooouuuuncaaaaaaeeeeiiiiooooouuuuncабвгдеёжзийклмнопрстуфхцчшщъыьэюя'
      ),
      E'[\u0300-\u036f\u0591-\u05c7\u064b-\u065f\u0670\u06d6-\u06ed\u3099-\u309a]+', '', 'g'
    ),
    E'[^[:alnum:]\u00c0-\u024f\u0370-\u03ff\u0400-\u052f\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\u0900-\u097f\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff10-\uff19\uff66-\uff9f]+', ' ', 'g'
  ))
$$;

revoke insert, update, delete on public."leads" from authenticated;
revoke insert, update, delete on public."deals" from authenticated;
