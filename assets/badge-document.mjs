export function badgeDocument(student,qr,{school,route,stop},escapeHtml){
  const firstName=String(student.nome||'').trim().split(/\s+/)[0];
  const fields=[
    ['Nome completo',student.nome],['Mãe',student.nomeMae],['Pai',student.nomePai],
    ['Endereço',student.logradouro],['Telefone',student.celular]
  ];
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crachá escolar</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:20px;font:14px Arial,sans-serif;color:#173756;background:#f5f8fc}
  main{display:flex;justify-content:center;flex-wrap:wrap;gap:20px}
  section{max-width:100%;text-align:center}
  .caption{margin:0 0 8px;color:#475f75;font-size:13px;font-weight:bold}
  .card{width:90mm;max-width:100%;min-height:135mm;padding:7mm;border:1px solid #b8cadd;border-radius:4mm;background:white;overflow-wrap:anywhere}
  h1,h2,p{margin:0}
  h1{font-size:19px;margin-bottom:10px}
  small{font-size:11px;color:#475f75}
  .school{margin-top:8px}
  svg{display:block;width:49mm;height:49mm;margin:14px auto 7px;max-width:100%}
  .first-name{font-size:20px;font-weight:bold}
  .badge-code{font-size:15px;font-weight:bold;margin:4px 0 12px}
  .routes{font-size:12px;margin-bottom:12px}
  .notice{font-size:11px;margin-top:8px}
  .back{text-align:left}
  .back h2{text-align:center;font-size:18px;margin-bottom:18px}
  dl{margin:0}
  dl div{padding-bottom:6px;margin-bottom:10px;border-bottom:1px solid #b8cadd;break-inside:avoid}
  dt{font-size:11px;font-weight:bold;color:#475f75}
  dd{margin:4px 0 0;min-height:1em;font-size:13px}
  footer{text-align:center}
  button{padding:10px 20px;margin:18px 0 8px;border:0;border-radius:9px;background:#175fba;color:white;cursor:pointer}
  footer p{font-size:12px;color:#475f75}
  @page{size:A4 portrait;margin:12mm}
  @media print{
    body{padding:0;background:white}
    main{display:block}
    section{break-inside:avoid}
    section+section{break-before:page}
    .card{margin:0 auto;border-color:#778da3}
    .caption,footer{display:none}
  }
</style></head><body>
<main>
  <section aria-label="Frente do crachá">
    <p class="caption">Frente do crachá</p>
    <div class="card">
      <h1>TRANSPORTE ESCOLAR</h1>
      <small>REDE MUNICIPAL · CARBONITA/MG</small>
      <p class="school">${escapeHtml(school)}</p>
      ${qr}
      <p class="first-name">${escapeHtml(firstName)}</p>
      <p class="badge-code">${escapeHtml(student.crachaCodigo)}</p>
      <p class="routes"><b>Rota:</b> ${escapeHtml(route)}<br><b>Ponto:</b> ${escapeHtml(stop)}</p>
      <small>Uso exclusivo no transporte escolar</small>
      <p class="notice">Encontrou este crachá? Entregue à escola ou à Secretaria de Educação.</p>
    </div>
  </section>
  <section aria-label="Verso do crachá">
    <p class="caption">Verso do crachá</p>
    <div class="card back">
      <h2>Dados pessoais</h2>
      <dl>${fields.map(([label,value])=>`<div><dt>${label}</dt><dd>${escapeHtml(String(value??'').trim()||'—')}</dd></div>`).join('')}</dl>
    </div>
  </section>
</main>
<footer>
  <button type="button" onclick="window.print()">Imprimir crachá</button>
  <p>Para imprimir frente e verso, selecione a opção de virar pela borda longa.</p>
</footer>
</body></html>`;
}
