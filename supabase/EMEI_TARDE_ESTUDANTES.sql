BEGIN;
DO $ BEGIN
  IF to_regprocedure('private.emei_tarde_transferir_chamadas()') IS NULL THEN
    RAISE EXCEPTION 'Execute primeiro o SQL corrigido de chamadas pendentes da EMEI.';
  END IF;
END $;
CREATE TABLE IF NOT EXISTS private.emei_tarde_dados_pendentes (
  ordem integer PRIMARY KEY REFERENCES private.emei_tarde_lista(ordem),
  dados jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE private.emei_tarde_dados_pendentes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.emei_tarde_dados_pendentes FROM PUBLIC,anon,authenticated,service_role;

DO $$ BEGIN
  IF to_regprocedure('private.rotas_emei_tarde_gestao_original(text,jsonb)') IS NULL THEN
    ALTER FUNCTION public.rotas_emei_tarde_gestao(text,jsonb) SET SCHEMA private;
    ALTER FUNCTION private.rotas_emei_tarde_gestao(text,jsonb) RENAME TO rotas_emei_tarde_gestao_original;
  END IF;
END $$;
REVOKE ALL ON FUNCTION private.rotas_emei_tarde_gestao_original(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.emei_tarde_salvar_dados(u public.usuarios, sid text, dados jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE anterior public.estudantes; depois public.estudantes; elevated public.usuarios;
BEGIN
  SELECT * INTO anterior FROM public.estudantes WHERE id=sid FOR UPDATE;
  IF anterior.id IS NULL THEN RAISE EXCEPTION 'Cadastro não encontrado.'; END IF;
  elevated:=u; elevated.perfil:='secretaria';
  PERFORM private.save_student_registration(elevated,jsonb_build_object('year','2026','item',dados||jsonb_build_object('id',sid)));
  SELECT * INTO depois FROM public.estudantes WHERE id=sid;
  IF depois."rotaId" IS DISTINCT FROM anterior."rotaId" OR depois."pontoId" IS DISTINCT FROM anterior."pontoId"
     OR depois."escolaId" IS DISTINCT FROM anterior."escolaId" OR depois."crachaCodigo" IS DISTINCT FROM anterior."crachaCodigo"
     OR depois."qrToken" IS DISTINCT FROM anterior."qrToken" THEN
    RAISE EXCEPTION 'Não foi possível preservar rota, escola, ponto e crachá; procure a Secretaria.';
  END IF;
END $$;
REVOKE ALL ON FUNCTION private.emei_tarde_salvar_dados(public.usuarios,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.emei_tarde_transferir_dados()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u public.usuarios; st public.estudantes; dados jsonb; item jsonb:='{}'::jsonb; k text; valor text;
BEGIN
  IF OLD.estudante_id IS NULL AND NEW.estudante_id IS NOT NULL THEN
    SELECT p.dados INTO dados FROM private.emei_tarde_dados_pendentes p WHERE p.ordem=NEW.ordem FOR UPDATE;
    IF dados IS NOT NULL THEN
      SELECT * INTO st FROM public.estudantes WHERE id=NEW.estudante_id FOR UPDATE;
      FOREACH k IN ARRAY ARRAY['logradouro','nomeMae','nomePai','responsavel','celular'] LOOP
        valor:=dados->>k;
        IF coalesce(valor,'')<>'' AND coalesce(to_jsonb(st)->>k,'')='' THEN item:=item||jsonb_build_object(k,valor); END IF;
      END LOOP;
      IF item<>'{}'::jsonb THEN u:=private.actor(); PERFORM private.emei_tarde_salvar_dados(u,NEW.estudante_id,item); END IF;
      DELETE FROM private.emei_tarde_dados_pendentes WHERE ordem=NEW.ordem;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.emei_tarde_transferir_dados() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS emei_tarde_transferir_dados ON private.emei_tarde_lista;
CREATE TRIGGER emei_tarde_transferir_dados AFTER UPDATE OF estudante_id ON private.emei_tarde_lista
FOR EACH ROW EXECUTE FUNCTION private.emei_tarde_transferir_dados();

CREATE OR REPLACE FUNCTION public.rotas_emei_tarde_gestao(action text,payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u public.usuarios; linha private.emei_tarde_lista; st public.estudantes; dados jsonb; item jsonb:='{}'::jsonb; k text; n integer;
BEGIN
  IF action NOT IN ('studentGet','studentSave') OR action IS NULL THEN
    RETURN private.rotas_emei_tarde_gestao_original(action,payload);
  END IF;
  u:=private.actor();
  IF NOT private.emei_tarde_permitido(u) THEN RAISE EXCEPTION 'Acesso não autorizado.' USING ERRCODE='42501'; END IF;
  n:=(payload->>'ordem')::integer;
  SELECT * INTO linha FROM private.emei_tarde_lista WHERE ordem=n FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aluno não encontrado na lista EMEI.'; END IF;
  IF action='studentGet' THEN
    IF linha.estudante_id IS NULL THEN
      SELECT p.dados INTO dados FROM private.emei_tarde_dados_pendentes p WHERE p.ordem=n;
      RETURN coalesce(dados,'{}'::jsonb)||jsonb_build_object('nome',linha.nome,'ordem',n,'pendente',true);
    END IF;
    SELECT * INTO st FROM public.estudantes WHERE id=linha.estudante_id;
    RETURN jsonb_build_object('ordem',n,'id',st.id,'nome',st.nome,'logradouro',st.logradouro,
      'nomeMae',st."nomeMae",'nomePai',st."nomePai",'responsavel',st.responsavel,'celular',st.celular,'pendente',false);
  END IF;
  dados:=payload->'item';
  IF jsonb_typeof(dados) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Dados inválidos.'; END IF;
  FOREACH k IN ARRAY ARRAY['nome','logradouro','nomeMae','nomePai','responsavel','celular'] LOOP
    IF dados ? k THEN item:=item||jsonb_build_object(k,private.clean(dados->>k,CASE WHEN k='logradouro' THEN 200 ELSE 140 END,k='nome')); END IF;
  END LOOP;
  IF linha.estudante_id IS NULL THEN
    IF item ? 'nome' THEN UPDATE private.emei_tarde_lista SET nome=item->>'nome' WHERE ordem=n; END IF;
    INSERT INTO private.emei_tarde_dados_pendentes(ordem,dados) VALUES(n,item-'nome')
    ON CONFLICT(ordem) DO UPDATE SET dados=private.emei_tarde_dados_pendentes.dados||excluded.dados;
    PERFORM private.audit(u,'EDITAR_EMEI_TARDE_PENDENTE','pontos','44557f4b-f81d-4bee-93ba-1d5ffae08099',n::text);
  ELSE
    PERFORM private.emei_tarde_salvar_dados(u,linha.estudante_id,item);
  END IF;
  UPDATE public.sync_state SET revision=revision+1 WHERE id=1;
  RETURN jsonb_build_object('success',true);
END $$;
REVOKE ALL ON FUNCTION public.rotas_emei_tarde_gestao(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rotas_emei_tarde_gestao(text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
