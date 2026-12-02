// Ambiente de demonstração (demo.premiumbateriasbv.com.br): roda o MESMO
// build da produção e se distingue só pelo hostname. Para testar no dev,
// abra http://demo.localhost:5173 (o navegador resolve *.localhost sozinho).
export function ehAmbienteDemo(hostname = window.location.hostname) {
  return hostname.startsWith('demo.');
}
