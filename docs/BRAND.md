# Brand (DECISIONS D10)

## Palette

| name | hex | use |
|---|---|---|
| Almond Green | `#102E25` | text, the top band, buttons |
| Paper | `#F8F7F2` | page background |
| Lime | `#DCFAAE` | accent on green: one or two things a view. On the first page, the wordmark and the badge only |
| Label | `#465D52` | secondary text |
| Panel | `#E9EFE6` | panels |
| Rule light | `#D8E1D8` | lines on paper; progress-bar track |
| On-dark | `#D6E8D9` | text on green |
| Rule dark | `#476255` | lines on green |
| Art | `#53785F` | illustration |
| Art deep | `#31543F` | hover on green |
| Footnote | `#AEC9B8` | small text on green |

State colours on paper: stop `#8C2F1E`, hold `#7A6A2F`, go `#1A7F4B`.
**Progress bars: encrypting is amber `#C08A1E`, uploading is green `#1A7F4B`**, each with its state
written in words beside it.

## Type

- **Source Serif 4** for headings (600; 400 for the first page's promises), **Archivo** for labels and
  buttons (uppercase), **Inter** for body text.
- All three are under the SIL Open Font License. **Self-host them** (L5): no Google Fonts.

## Shape and tone

- Square corners. A green band at the top of each page, paper below it.
- Short copy. Say the thing and stop.
- No stock photos and no padlock clip-art. Icons only on controls, and **GitHub's mark**, as GitHub
  publishes it (github.com/logos), in one colour, beside "View source": people know it faster than words.
- **The app's icon** (`packages/web/favicon.svg`): a lime A on Almond Green, drawn as a shape, not set in
  a font, so it is the same everywhere. `scripts/images.ts` draws the other sizes from it.
- **The link preview** (`og-image.png`, 1200 by 630): the home page's band, wordmark, badge and heading,
  and "Free · Open source · No account". No address on it, so every instance can use it.
