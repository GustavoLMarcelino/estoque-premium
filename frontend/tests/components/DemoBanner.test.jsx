import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { Suspense } from 'react';

const ambiente = vi.hoisted(() => ({ demo: false }));
vi.mock('../../src/utils/ambiente.js', async (original) => ({
  ...(await original()),
  ehAmbienteDemo: () => ambiente.demo,
}));
vi.mock('../../src/pages/Premium/PremiumWrapper', () => ({ default: () => <div>landing da loja</div> }));

import DemoBanner from '../../src/components/DemoBanner/DemoBanner.jsx';
import { Raiz } from '../../src/App.jsx';

afterEach(() => {
  ambiente.demo = false;
  document.documentElement.classList.remove('demo-mode');
});

describe('ehAmbienteDemo (hostname)', () => {
  // vi.importActual: a função de verdade, sem o mock deste arquivo
  it('só o subdomínio demo. é demonstração', async () => {
    const { ehAmbienteDemo } = await vi.importActual('../../src/utils/ambiente.js');
    expect(ehAmbienteDemo('demo.premiumbateriasbv.com.br')).toBe(true);
    expect(ehAmbienteDemo('demo.localhost')).toBe(true);
    expect(ehAmbienteDemo('premiumbateriasbv.com.br')).toBe(false);
    expect(ehAmbienteDemo('www.premiumbateriasbv.com.br')).toBe(false);
    expect(ehAmbienteDemo('localhost')).toBe(false);
  });
});

describe('DemoBanner', () => {
  it('na produção não aparece nem marca o html', () => {
    render(<DemoBanner />);
    expect(screen.queryByText(/Ambiente de demonstração/)).not.toBeInTheDocument();
    expect(document.documentElement.classList.contains('demo-mode')).toBe(false);
  });

  it('no demo aparece e liga o respiro do rodapé (html.demo-mode)', () => {
    ambiente.demo = true;
    const { unmount } = render(<DemoBanner />);
    expect(screen.getByText('Ambiente de demonstração — dados fictícios')).toBeInTheDocument();
    expect(document.documentElement.classList.contains('demo-mode')).toBe(true);
    unmount();
    expect(document.documentElement.classList.contains('demo-mode')).toBe(false);
  });
});

describe('Rota /', () => {
  const renderizar = () => render(
    <MemoryRouter initialEntries={['/']}>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/" element={<Raiz />} />
          <Route path="/login" element={<div>tela de login</div>} />
        </Routes>
      </Suspense>
    </MemoryRouter>,
  );

  it('na produção mostra a landing da loja', async () => {
    renderizar();
    expect(await screen.findByText('landing da loja')).toBeInTheDocument();
  });

  it('no demo vai direto para o login', () => {
    ambiente.demo = true;
    renderizar();
    expect(screen.getByText('tela de login')).toBeInTheDocument();
    expect(screen.queryByText('landing da loja')).not.toBeInTheDocument();
  });
});
