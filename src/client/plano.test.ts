/** Painel e páginas públicas da camada de plano (PLG). */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ler = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), "utf8");

const ARQUIVOS_PLANO = [
  ["lib", "plano.ts"],
  ["components", "plano-ui.tsx"],
  ["components", "plano-view.tsx"],
  ["components", "relatorios-view.tsx"],
  ["components", "acessos-view.tsx"],
  ["public", "marca.tsx"],
];

test("PLG painel: telas de plano, relatórios e acessos entram no menu Mais", () => {
  const format = ler("lib", "format.ts");
  for (const id of ['"plano"', '"relatorios"', '"acessos"']) assert.ok(format.includes(id), `falta ${id} no menu`);
  const app = ler("app.tsx");
  for (const nome of ["PlanoView", "RelatoriosView", "AcessosView", "AvisoPlanoConectado", "limparPlano"]) {
    assert.ok(app.includes(nome), `app.tsx deve usar ${nome}`);
  }
  assert.ok(app.split("\n").length < 200, "app.tsx segue enxuto");
});

test("PLG painel: Hoje mostra o uso do mês e conclusões atualizam o plano", () => {
  const hoje = ler("components", "hoje-view.tsx");
  assert.ok(hoje.includes("CartaoUso"));
  assert.ok(hoje.includes("recarregarPlano"));
  assert.ok(ler("components", "agenda-view.tsx").includes("recarregarPlano"));
  assert.ok(ler("components", "agenda-view.tsx").includes("pode_criar_atendimento"));
});

test("PLG painel: Seu plano mostra uso, teto, situação e anamnese sempre liberada", () => {
  const view = ler("components", "plano-view.tsx");
  assert.ok(view.includes("AnelUso"));
  assert.ok(view.includes("estado.teto"));
  assert.ok(view.includes("SeloPlano"));
  assert.ok(view.includes("anamnese"));
  assert.ok(view.includes("nenhuma cobrança") || view.includes("não faz nenhuma cobrança"));
});

test("PLG público: marca facin some quando a loja diz marca_facin=false", () => {
  const marca = ler("public", "marca.tsx");
  assert.ok(marca.includes("Horário marcado com o"));
  assert.ok(marca.includes("marca_facin"));
  assert.ok(marca.includes("if (props.marca !== true) return null"));
  for (const arquivo of ["vitrine.tsx", "agendar.tsx", "landing.tsx"]) {
    const src = ler("public", arquivo);
    assert.ok(src.includes("SeloFacin"), `${arquivo} deve ter a linha da marca`);
    assert.ok(!/>\s*facin\s*<\/p>/.test(src) || src.includes("marca === true"), `${arquivo} não pode fixar a marca`);
  }
});

test("PLG texto: sem preço prometido, sem travessão longo e sem jargão nas telas", () => {
  for (const partes of ARQUIVOS_PLANO) {
    const src = ler(...partes);
    const nome = partes.join("/");
    assert.ok(!/39[,.]90|9[,.]90|19[,.]90/.test(src), `${nome} não mostra preço`);
    assert.ok(!src.includes("\u2014"), `${nome} sem travessão longo`);
    assert.ok(!/dashboard|trial|onboarding|micro saas/i.test(src), `${nome} sem jargão`);
  }
});
