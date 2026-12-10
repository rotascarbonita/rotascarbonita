BEGIN;
ALTER TABLE private.emei_tarde_lista DROP CONSTRAINT IF EXISTS emei_tarde_lista_ordem_check;
ALTER TABLE private.emei_tarde_lista ADD CONSTRAINT emei_tarde_lista_ordem_check CHECK (ordem > 0);
CREATE TABLE IF NOT EXISTS private.emei_tarde_vinculos_anteriores (
  estudante_id text PRIMARY KEY REFERENCES public.estudantes(id),
  vinculado_em timestamptz NOT NULL
);
ALTER TABLE private.emei_tarde_vinculos_anteriores ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.emei_tarde_vinculos_anteriores FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.rotas_emei_tarde_gestao(action text, payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u public.usuarios; n integer; sid text; estudante public.estudantes;
BEGIN
  u:=private.actor();
  IF NOT private.emei_tarde_permitido(u) THEN
    RAISE EXCEPTION 'Acesso à EMEI — Tarde não autorizado.' USING ERRCODE='42501';
  END IF;
  IF action='list' THEN
    RETURN jsonb_build_object(
      'pendentes',(SELECT coalesce(jsonb_agg(jsonb_build_object('ordem',l.ordem,'nome',l.nome) ORDER BY l.ordem),'[]'::jsonb) FROM private.emei_tarde_lista l WHERE l.estudante_id IS NULL),
      'vinculados',(SELECT coalesce(jsonb_agg(jsonb_build_object('ordem',l.ordem,'id',s.id,'nome',s.nome) ORDER BY s.nome),'[]'::jsonb) FROM private.emei_tarde_lista l JOIN public.estudantes s ON s.id=l.estudante_id),
      'candidatos',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'nome',s.nome) ORDER BY s.nome),'[]'::jsonb) FROM public.estudantes s WHERE private.emei_tarde_elegivel(s) AND NOT EXISTS (SELECT 1 FROM private.emei_tarde_lista x WHERE x.estudante_id=s.id))
    );
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('emei:tarde:links',0));
  IF action IN ('link','add') THEN
    sid:=payload->>'studentId';
    SELECT s.* INTO estudante FROM public.estudantes s WHERE s.id=sid AND private.emei_tarde_elegivel(s) FOR SHARE;
    IF estudante.id IS NULL THEN RAISE EXCEPTION 'Aluno inexistente ou não elegível.'; END IF;
    IF EXISTS (SELECT 1 FROM private.emei_tarde_lista WHERE estudante_id=sid) THEN RAISE EXCEPTION 'Aluno já vinculado.'; END IF;
    IF action='link' THEN
      n:=(payload->>'ordem')::integer;
      UPDATE private.emei_tarde_lista SET estudante_id=sid,vinculado_em=coalesce((SELECT vinculado_em FROM private.emei_tarde_vinculos_anteriores WHERE estudante_id=sid),clock_timestamp()) WHERE ordem=n AND estudante_id IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'Linha inexistente ou já vinculada.'; END IF;
    ELSE
      SELECT greatest(coalesce(max(ordem),37),37)+1 INTO n FROM private.emei_tarde_lista;
      INSERT INTO private.emei_tarde_lista(ordem,nome,estudante_id,vinculado_em) VALUES (n,estudante.nome,sid,coalesce((SELECT vinculado_em FROM private.emei_tarde_vinculos_anteriores WHERE estudante_id=sid),clock_timestamp()));
    END IF;
  ELSIF action='remove' THEN
    sid:=payload->>'studentId';
    SELECT ordem INTO n FROM private.emei_tarde_lista WHERE estudante_id=sid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Aluno não está na lista.'; END IF;
    INSERT INTO private.emei_tarde_vinculos_anteriores(estudante_id,vinculado_em)
      SELECT estudante_id,vinculado_em FROM private.emei_tarde_lista WHERE ordem=n
      ON CONFLICT(estudante_id) DO UPDATE SET vinculado_em=least(private.emei_tarde_vinculos_anteriores.vinculado_em,excluded.vinculado_em);
    IF n<=37 THEN UPDATE private.emei_tarde_lista SET estudante_id=NULL,vinculado_em=NULL WHERE ordem=n;
    ELSE DELETE FROM private.emei_tarde_lista WHERE ordem=n; END IF;
  ELSE RAISE EXCEPTION 'Ação não reconhecida.';
  END IF;
  PERFORM private.audit(u,CASE WHEN action='remove' THEN 'REMOCAO_EMEI_TARDE' ELSE 'VINCULO_EMEI_TARDE' END,'estudantes',sid,n::text);
  UPDATE public.sync_state SET revision=revision+1 WHERE id=1;
  RETURN jsonb_build_object('success',true);
END $$;
REVOKE ALL ON FUNCTION public.rotas_emei_tarde_gestao(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rotas_emei_tarde_gestao(text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
