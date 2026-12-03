import { useEffect } from 'react';
import { ehAmbienteDemo } from '../../utils/ambiente';

// Faixa fixa no RODAPÉ (o topo é da topbar fixa do mobile). Altura = 32px +
// área segura do iOS (env(safe-area-inset-bottom), com o texto nos 32px de
// cima), espelhada no padding-bottom de html.demo-mode body (index.css) para
// não cobrir o fim da página. Fora do demo não renderiza nada.
export default function DemoBanner() {
  const demo = ehAmbienteDemo();

  useEffect(() => {
    if (!demo) return undefined;
    const html = document.documentElement;
    html.classList.add('demo-mode');
    return () => html.classList.remove('demo-mode');
  }, [demo]);

  if (!demo) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 flex h-[calc(2rem+env(safe-area-inset-bottom))] items-center justify-center whitespace-nowrap bg-amber-400 px-4 pb-[env(safe-area-inset-bottom)] text-xs font-semibold text-slate-900">
      Ambiente de demonstração — dados fictícios
    </div>
  );
}
