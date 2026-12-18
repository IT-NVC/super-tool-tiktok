// Opening sentence of the PRICE ANCHOR scene (scene 2). The rest of scene 2 stays the Master Agent's fixed template;
// only this sentence changes from product to product, so videos of the same account don't all open scene 2 with the
// same words (TikTok flags near-identical dialogue as duplicate content). Never claim the platform ("sàn", TikTok)
// subsidizes the price or that a voucher exists: TikTok Shop treats unsupported price claims as misleading content.
const PRICE_OPENERS = [
  'Mà ngày hôm nay, trợ giá trên kênh của em cực kỳ đậm sâu luôn!',
  'Mà ngày hôm nay, giá trên kênh em đang được khuyến mãi cực kỳ đậm sâu!',
  'Mà ngày hôm nay, giá trên kênh em đang giảm cực kỳ đậm sâu luôn nha các bác!',
  'Mà ngày hôm nay, kênh em đang giảm giá siêu đậm, siêu sâu luôn!',
  'Mà ngày hôm nay, kênh em đang xả deal giảm giá cực sốc luôn các bác ơi!',
  'Mà ngày hôm nay, kênh em đang chạy giảm giá chớp nhoáng cực kỳ sâu luôn!',
  'Mà ngày hôm nay, em giảm giá cực kỳ đậm cho các bác trên kênh luôn!',
  'Mà ngày hôm nay, giá trên kênh em đang được sale sập sàn luôn các bác ạ!',
  'Mà ngày hôm nay, kênh em đang có deal giá hời cực kỳ luôn nha các bác!',
  'Mà ngày hôm nay, kênh em được trợ giá đậm sâu, giảm cực mạnh cho các bác luôn!'
];

// Cycles through a list from a random start, so separate runs don't all begin with the same sentence
function rotation(list) {
  let i = Math.floor(Math.random() * list.length);
  return () => list[i++ % list.length];
}

// Fixed dialogue of scene 2 (after its opener) and scene 3. Only the price levels are filled in: the tool rebuilds
// both lines from these templates after ChatGPT answers, so the words are always exactly these.
const PRICE_ANCHOR_TEMPLATE = 'Giá không phải là [M1] đâu, không phải là [M2], [GIÁ SÁT] cũng không luôn! ' +
  'Mà mỗi một tài khoản các bác mình sẽ nhìn thấy một mức giá khác nhau nha!';
// Scene 3: 3 fixed sentences, then ONE short sentence ChatGPT writes for the product (its name + a benefit)
const CTA_PRODUCT_SLOT = '[TÊN SẢN PHẨM + CÔNG DỤNG]';
const CTA_TEMPLATE = 'Cho nên các bác bấm tay ngay vào giỏ hàng góc trái màn hình giúp em! ' +
  'Nếu thấy giá chưa tới [GIÁ SÁT] thì săn liền, săn lẹ giúp em ạ! ' +
  `Dịp chớp nhoáng hôm nay thôi, hết là về giá gốc đó ạ! ${CTA_PRODUCT_SLOT}`;

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// The 3 price levels ChatGPT wrote in scene 2 ("không phải là [M1] đâu, không phải là [M2], [GIÁ SÁT] cũng không"),
// null when scene 2 does not have all 3
function parsePriceLevels(dialogue) {
  const m = clean(dialogue).match(/không phải là\s+(.+?)\s+đâu\s*,\s*(?:mà\s+)?(?:cũng\s+)?không phải là\s+(.+?)\s*,\s*(?:mà\s+)?(.+?)\s+cũng không/i);
  if (!m) return null;
  const [m1, m2, close] = m.slice(1, 4).map(s => clean(s).replace(/[!.,]+$/, ''));
  return m1 && m2 && close ? { m1, m2, close } : null;
}

// The product sentence ChatGPT put at the end of scene 3: what follows the "... giá gốc ..." sentence ('' if none)
function ctaProductLine(scene3Dialogue) {
  const text = clean(scene3Dialogue);
  const at = text.toLowerCase().lastIndexOf('giá gốc');
  if (at < 0) return '';
  const m = text.slice(at).match(/^[^!.?]*[!.?]+\s*(.*)$/);
  const line = m ? m[1].trim() : '';
  if (!line || line.includes('[')) return '';
  return /[!.?]$/.test(line) ? line : `${line}!`;
}

// Scene 2 and scene 3 dialogue rebuilt word for word from the templates. opener: the sentence given to ChatGPT for
// this product (null: keep the one ChatGPT wrote before "Giá không phải"). Scene 3 ends with ChatGPT's own product
// sentence (productLine, '' when ChatGPT wrote none). Returns null when scene 2 lacks the 3 prices.
function fixedDialogues(scene2Dialogue, scene3Dialogue, opener) {
  const levels = parsePriceLevels(scene2Dialogue);
  if (!levels) return null;
  const written = clean(scene2Dialogue);
  const at = written.search(/giá không phải là/i);
  const open = clean(opener) || (at > 0 ? written.slice(0, at).trim() : '');
  const fill = t => t.replace('[M1]', levels.m1).replace('[M2]', levels.m2).replace('[GIÁ SÁT]', levels.close);
  const productLine = ctaProductLine(scene3Dialogue);
  return {
    levels,
    productLine,
    priceAnchor: clean(`${open} ${fill(PRICE_ANCHOR_TEMPLATE)}`),
    cta: clean(fill(CTA_TEMPLATE).replace(CTA_PRODUCT_SLOT, productLine))
  };
}

module.exports = {
  PRICE_OPENERS, PRICE_ANCHOR_TEMPLATE, CTA_TEMPLATE, CTA_PRODUCT_SLOT, rotation, parsePriceLevels, ctaProductLine,
  fixedDialogues
};
