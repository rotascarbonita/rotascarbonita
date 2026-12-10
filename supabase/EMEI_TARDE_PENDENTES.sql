BEGIN;
CREATE TABLE IF NOT EXISTS private.emei_tarde_chamadas_pendentes (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  ordem integer NOT NULL REFERENCES private.emei_tarde_lista(ordem),
  data date NOT NULL CHECK (data >= DATE '2026-01-01' AND data < DATE '2027-01-01'),
  sentido text NOT NULL CHECK (sentido IN ('IDA','VOLTA')),
  status text NOT NULL CHECK (status IN ('PRESENTE','AUSENTE')),
  usuario_id text NOT NULL REFERENCES public.usuarios(id),
  registrado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(ordem,data,sentido)
);
ALTER TABLE private.emei_tarde_chamadas_pendentes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.emei_tarde_chamadas_pendentes FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.emei_tarde_transferir_chamadas()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF OLD.estudante_id IS NULL AND NEW.estudante_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM private.emei_tarde_chamadas_pendentes p JOIN private.emei_tarde_chamadas c
      ON c.estudante_id=NEW.estudante_id AND c.data=p.data AND c.sentido=p.sentido WHERE p.ordem=NEW.ordem) THEN
      RAISE EXCEPTION 'Este cadastro já possui chamada para a mesma data e viagem. Confira o histórico antes de vincular.';
    END IF;
    SELECT least(NEW.vinculado_em,coalesce(min(p.data)::timestamp AT TIME ZONE 'America/Sao_Paulo',NEW.vinculado_em))
      INTO NEW.vinculado_em FROM private.emei_tarde_chamadas_pendentes p WHERE p.ordem=NEW.ordem;
    INSERT INTO private.emei_tarde_chamadas(id,estudante_id,data,sentido,status,origem,usuario_id,registrado_em)
      SELECT p.id,NEW.estudante_id,p.data,p.sentido,p.status,'MANUAL',p.usuario_id,p.registrado_em
      FROM private.emei_tarde_chamadas_pendentes p WHERE p.ordem=NEW.ordem;
    DELETE FROM private.emei_tarde_chamadas_pendentes WHERE ordem=NEW.ordem;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.emei_tarde_transferir_chamadas() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS emei_tarde_transferir_chamadas ON private.emei_tarde_lista;
CREATE TRIGGER emei_tarde_transferir_chamadas BEFORE UPDATE OF estudante_id ON private.emei_tarde_lista
FOR EACH ROW EXECUTE FUNCTION private.emei_tarde_transferir_chamadas();

DO $$ BEGIN
  IF to_regprocedure('private.rotas_emei_tarde_original(text,jsonb)') IS NULL THEN
    ALTER FUNCTION public.rotas_emei_tarde(text,jsonb) SET SCHEMA private;
    ALTER FUNCTION private.rotas_emei_tarde(text,jsonb) RENAME TO rotas_emei_tarde_original;
  END IF;
END $$;
REVOKE ALL ON FUNCTION private.rotas_emei_tarde_original(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.rotas_emei_tarde(action text,payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u public.usuarios; result jsonb; d date; n integer; l private.emei_tarde_lista;
  c private.emei_tarde_chamadas_pendentes; direction text; status_val text; duplicate_val boolean;
BEGIN
  IF action='snapshot' THEN
    result:=private.rotas_emei_tarde_original(action,payload);
    d:=(result->>'day')::date;
    RETURN jsonb_set(jsonb_set(result,'{students}',(result->'students') || coalesce((
      SELECT jsonb_agg(jsonb_build_object('id','emei-pendente-'||l.ordem,'nome',l.nome,
        'turnos',jsonb_build_array('TARDE'),'ativo',l.estudante_id IS NULL,'pendente',l.estudante_id IS NULL) ORDER BY l.ordem)
      FROM private.emei_tarde_lista l LEFT JOIN public.estudantes st ON st.id=l.estudante_id
      WHERE l.estudante_id IS NULL OR NOT private.emei_tarde_elegivel(st)),'[]'::jsonb)),
      '{calls}',(result->'calls') || coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id',c.id,'data',c.data,'dia',c.data,'turno','TARDE','sentido',c.sentido,'status',c.status,
        'origem','MANUAL','estudanteId','emei-pendente-'||c.ordem,'usuarioId',c.usuario_id,'registradoEm',c.registrado_em))
        FROM private.emei_tarde_chamadas_pendentes c JOIN private.emei_tarde_lista l ON l.ordem=c.ordem
        WHERE c.data=d AND l.estudante_id IS NULL),'[]'::jsonb));
  END IF;
  IF action IS DISTINCT FROM 'attendance' OR coalesce(payload->>'studentId','') !~ '^emei-pendente-[1-9][0-9]*$' OR coalesce(payload->>'qr','')<>'' THEN
    RETURN private.rotas_emei_tarde_original(action,payload);
  END IF;
  u:=private.actor();
  IF NOT private.emei_tarde_permitido(u) THEN RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501'; END IF;
  IF payload->>'turno' IS DISTINCT FROM 'TARDE' OR
    (payload ? 'pointId' AND payload->>'pointId' IS DISTINCT FROM '44557f4b-f81d-4bee-93ba-1d5ffae08099') OR
    (payload ? 'routeId' AND payload->>'routeId' IS DISTINCT FROM 'b7010459-b232-499f-bdd4-112bc1c28d77') THEN
    RAISE EXCEPTION 'Esta operação é exclusiva da EMEI — Tarde.';
  END IF;
  d:=coalesce(nullif(payload->>'day','')::date,private.today());
  IF d<DATE '2026-01-01' OR d>=DATE '2027-01-01' OR d>private.today() THEN RAISE EXCEPTION 'Selecione uma data válida de 2026, até hoje.'; END IF;
  direction:=coalesce(payload->>'sentido','IDA'); status_val:=coalesce(payload->>'status','PRESENTE');
  IF direction NOT IN ('IDA','VOLTA') OR status_val NOT IN ('PRESENTE','AUSENTE') THEN RAISE EXCEPTION 'Chamada inválida.'; END IF;
  n:=substring(payload->>'studentId' FROM '^emei-pendente-([1-9][0-9]*)$')::integer;
  PERFORM pg_advisory_xact_lock(hashtextextended('emei:tarde:'||d::text,0));
  SELECT * INTO l FROM private.emei_tarde_lista WHERE ordem=n AND estudante_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Lista alterada. Atualize a chamada.'; END IF;
  IF coalesce((SELECT encerrado FROM private.emei_tarde_dias WHERE data=d),false) THEN RAISE EXCEPTION 'Chamada encerrada. Reabra o dia antes de alterar.'; END IF;
  SELECT * INTO c FROM private.emei_tarde_chamadas_pendentes WHERE ordem=n AND data=d AND sentido=direction FOR UPDATE;
  duplicate_val:=c.id IS NOT NULL AND c.status=status_val;
  IF NOT duplicate_val THEN
    INSERT INTO private.emei_tarde_chamadas_pendentes(ordem,data,sentido,status,usuario_id) VALUES(n,d,direction,status_val,u.id)
    ON CONFLICT(ordem,data,sentido) DO UPDATE SET status=excluded.status,usuario_id=excluded.usuario_id,registrado_em=clock_timestamp() RETURNING * INTO c;
    PERFORM private.audit(u,'CHAMADA_EMEI_TARDE_PENDENTE','pontos',n::text,d::text||' '||direction||' '||status_val);
    UPDATE public.sync_state SET revision=revision+1 WHERE id=1;
  END IF;
  RETURN jsonb_build_object('id',c.id,'status',c.status,'studentName',l.nome,'sentido',direction,
    'turno','TARDE','duplicate',duplicate_val,'registradoEm',c.registrado_em);
END $$;
REVOKE ALL ON FUNCTION public.rotas_emei_tarde(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rotas_emei_tarde(text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;

