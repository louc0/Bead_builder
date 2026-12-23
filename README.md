# Bead Builder

Transforma pixel art em um esquema de beads com cores MARD e conta quantos beads de cada cor serão usados. Funciona direto no navegador, sem enviar a imagem a nenhum servidor.

## Como usar

- [ ] Escolha uma imagem (ou arraste, ou cole)
- [ ] Ajuste a semelhança mínima: quanto menor, menos beads
- [ ] Defina largura e altura máximas, em beads
- [ ] Escolha o kit que você tem
- [ ] Ajuste o máximo de cores no slider
- [ ] Marque "Não tenho" nas cores que faltam; o site procura substitutas
- [ ] Toque em uma cor para destacá-la enquanto monta
- [ ] Baixe o esquema em PNG

## Instalar no Android

- [ ] Abra o site no Chrome
- [ ] Toque em "Instalar app" (ou menu ⋮ e "Adicionar à tela inicial")

Depois da primeira visita, o app também abre sem internet.

## Como a conversão funciona

1. **Pixel original:** descobre quanto a pixel art foi ampliada e volta ao desenho 1:1.
2. **Cor de cada bead:** usa a cor predominante da célula (pixel art) ou a média em luz linear (foto).
3. **Cor MARD mais próxima:** compara com CIEDE2000, que segue a percepção do olho.
4. **Limite de cores:** é um k-medoides restrito à paleta MARD. Minimiza `quantidade × ΔE²` por eliminação para trás, seguida de refinamento.
5. **Economia de beads:** testa grades com quadrados de vários tamanhos e posições, mede a semelhança de cada uma com o original e usa a que gasta menos beads acima do mínimo pedido. Cada pixel pesa `1 / √(frequência da cor)`, para que contornos e detalhes pequenos não sumam.
6. **Imagem que já tem grade:** se há linhas igualmente espaçadas, cada célula vira um bead. Códigos escritos e réguas numeradas são ignorados.

## Arquivos

| Arquivo | Função |
| --- | --- |
| `index.html` | Estrutura da página |
| `style.css` | Aparência |
| `js/palette.js` | Tabela MARD (edite aqui para corrigir uma cor) |
| `js/convert.js` | Cálculos |
| `js/grid.js` | Reconhece esquemas com linhas de grade |
| `js/app.js` | Interface |
| `manifest.webmanifest`, `icons/` | Nome e ícone do app instalado |
| `sw.js` | Uso sem internet |
| `test/` | Testes: `node --test` |

## Sobre as cores

- Os hexadecimais são referências da comunidade, não medições oficiais. Fontes: [Zippland/perler-beads](https://github.com/Zippland/perler-beads) e [pixelbead.art](https://www.pixelbead.art/zh/guides/mard-bead-color-chart), esta última também para a composição dos kits.
- A cor H1 fica de fora da conversão porque é transparente.
