import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = Number(process.env.PORT || 3123);
const openAiKey = process.env.OPENAI_API_KEY;
const textModel = process.env.OPENAI_TEXT_MODEL || 'gpt-4.1';
const imageModel = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 18 * 1024 * 1024,
    files: 16
  },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      cb(new Error('Only image uploads are supported.'));
      return;
    }
    cb(null, true);
  }
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: Boolean(openAiKey),
    textModel,
    imageModel,
    message: openAiKey ? 'OpenAI key loaded.' : 'OPENAI_API_KEY is missing.'
  });
});

app.post('/api/concepts', upload.array('images', 8), async (req, res) => {
  try {
    requireOpenAiKey();
    const files = requireImages(req.files, 1);
    const brand = cleanString(req.body.brand, 800);

    const response = await openAiJson('/v1/responses', {
      model: textModel,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: buildConceptPrompt(brand) },
            ...files.map((file) => ({
              type: 'input_image',
              image_url: bufferToDataUrl(file),
              detail: 'high'
            }))
          ]
        }
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'adforge_concepts',
          strict: true,
          schema: conceptSchema()
        }
      },
      max_output_tokens: 6000
    });

    const rawText = extractResponseText(response);
    if (!rawText) {
      throw apiError('OpenAI returned no concept text. Try a clearer product image or shorter brand context.', 502, response);
    }

    const parsed = parseJsonObject(rawText);
    const concepts = normalizeConcepts(parsed.concepts);
    if (!concepts.length) {
      throw apiError('OpenAI returned no usable concepts. Try again with a clearer product image.', 502, response);
    }

    res.json({ concepts });
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/ads', upload.array('images', 16), async (req, res) => {
  try {
    requireOpenAiKey();
    const files = requireImages(req.files, 1);
    const concept = parseConcept(req.body.concept);
    const brand = cleanString(req.body.brand, 800);
    const prompt = buildImagePrompt(concept, brand);

    const result = await createImageEdit(files, prompt);
    const image = result?.data?.[0];
    if (!image?.b64_json && !image?.url) {
      throw apiError('OpenAI returned no image data for this ad.', 502, result);
    }

    res.json({
      imageUrl: image.url || `data:image/png;base64,${image.b64_json}`,
      revisedPrompt: image.revised_prompt || null
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.use((error, _req, res, _next) => {
  sendError(res, error);
});

app.listen(port, () => {
  console.log(`AdForge running at http://localhost:${port}`);
  if (!openAiKey) {
    console.warn('OPENAI_API_KEY is missing. Add it to .env before generating ads.');
  }
});

function requireOpenAiKey() {
  if (!openAiKey) {
    throw apiError('Server is missing OPENAI_API_KEY. Add it to .env and restart.', 500);
  }
}

function requireImages(files, minCount) {
  if (!Array.isArray(files) || files.length < minCount) {
    throw apiError('Upload at least one product image.', 400);
  }
  return files;
}

function cleanString(value, maxLength) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

async function openAiJson(endpoint, body) {
  const response = await fetch(`https://api.openai.com${endpoint}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openAiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  const payload = await readJsonSafely(response);
  if (!response.ok) {
    throw openAiError(payload, response.status);
  }
  return payload;
}

async function createImageEdit(files, prompt) {
  try {
    return await postImageEdit(files, prompt, 'image[]');
  } catch (error) {
    const message = String(error.message || '').toLowerCase();
    if (error.status === 400 && (message.includes('image') || message.includes('unknown'))) {
      return postImageEdit(files, prompt, 'image');
    }
    throw error;
  }
}

async function postImageEdit(files, prompt, imageFieldName) {
  const formData = new FormData();
  formData.append('model', imageModel);
  formData.append('prompt', prompt);
  formData.append('n', '1');
  formData.append('size', '1024x1024');
  formData.append('quality', 'high');
  formData.append('output_format', 'png');

  files.slice(0, 8).forEach((file, index) => {
    const extension = file.mimetype.includes('webp') ? 'webp' : 'png';
    const blob = new Blob([file.buffer], { type: file.mimetype || 'image/png' });
    formData.append(imageFieldName, blob, `reference-${index + 1}.${extension}`);
  });

  const response = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { Authorization: `Bearer ${openAiKey}` },
    body: formData
  });

  const payload = await readJsonSafely(response);
  if (!response.ok) {
    throw openAiError(payload, response.status);
  }
  return payload;
}

async function readJsonSafely(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: { message: text.slice(0, 500) } };
  }
}

function openAiError(payload, status) {
  const message = payload?.error?.message || `OpenAI request failed with status ${status}.`;
  return apiError(message, status, payload);
}

function apiError(message, status = 500, details = null) {
  const error = new Error(message);
  error.status = status;
  error.details = details;
  return error;
}

function sendError(res, error) {
  const status = Number(error.status || 500);
  const safeStatus = status >= 400 && status < 600 ? status : 500;
  res.status(safeStatus).json({
    error: error.message || 'Unexpected server error.',
    status: safeStatus
  });
}

function bufferToDataUrl(file) {
  return `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
}

function extractResponseText(response) {
  if (typeof response?.output_text === 'string') {
    return response.output_text.trim();
  }

  const chunks = [];
  const visit = (node) => {
    if (!node) return;
    if (typeof node === 'string') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node.type === 'output_text' && typeof node.text === 'string') {
      chunks.push(node.text);
    }
    if (node.type === 'message' && node.status === 'incomplete') {
      chunks.push('');
    }
    visit(node.content);
    visit(node.output);
  };

  visit(response?.output);
  return chunks.join('\n').trim();
}

function parseJsonObject(rawText) {
  try {
    return JSON.parse(rawText);
  } catch {
    const start = rawText.indexOf('{');
    const end = rawText.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(rawText.slice(start, end + 1));
    }
  }
  throw apiError('Concept response was not valid JSON. Try generating concepts again.', 502);
}

function normalizeConcepts(concepts) {
  if (!Array.isArray(concepts)) return [];
  return concepts.slice(0, 10).map((concept, index) => ({
    id: `concept-${index + 1}`,
    name: cleanString(concept.name || `Concept ${index + 1}`, 80),
    headline: cleanString(concept.headline || concept.tagline || 'Built to be remembered', 80),
    tagline: cleanString(concept.tagline || '', 80),
    visual: cleanString(concept.visual || 'A refined product-led composition with strong lighting and clear brand presence.', 1200),
    typography: cleanString(concept.typography || 'Confident editorial type with clear hierarchy.', 500),
    emotion: cleanString(concept.emotion || 'A direct appeal to desire, identity, and confidence.', 500),
    reference: cleanString(concept.reference || 'Contemporary luxury print advertising', 220),
    style: cleanString(concept.style || 'Product Hero', 80)
  }));
}

function parseConcept(rawConcept) {
  if (!rawConcept) {
    throw apiError('Missing selected concept.', 400);
  }
  try {
    return normalizeConcepts([JSON.parse(rawConcept)])[0];
  } catch {
    throw apiError('Selected concept could not be read.', 400);
  }
}

function buildConceptPrompt(brand) {
  return `You are a world-class creative director and senior advertising art director.

Analyze the uploaded product and reference images. Generate exactly 10 distinct static advertisement concepts that can become square social or print ads.
${brand ? `\nBrand / product context: ${brand}` : ''}

Every concept must feature the real uploaded product prominently. Do not invent a different package, label, or product type.

For each concept, provide:
- name: sharp memorable campaign name
- headline: punchy copy line, max 7 words
- tagline: concise brand voice line, max 6 words
- visual: exact scene, composition, lighting, product placement, color grade, and background details in 2-3 sentences
- typography: font style, placement, hierarchy, and color
- emotion: one human truth or buyer motivation
- reference: 1-2 real campaigns, publications, photographers, or art movements
- style: one of Luxury Editorial, Minimalist, Cinematic, Brutalist, Retro/Archival, Street/Urban, Surrealist, Documentary, High Fashion, Product Hero

Make the 10 concepts diverse, specific, premium, and executable. Avoid generic AI language.`;
}

function buildImagePrompt(concept, brand) {
  return `Create a finished square static advertisement with Cannes Lions level art direction.

The uploaded image references include the real product. Preserve the product's shape, label, colors, proportions, and visual identity. The product must be the hero and clearly recognizable.

Campaign: ${concept.name}
Headline to typeset clearly in the image: ${concept.headline}
Tagline: ${concept.tagline || 'none'}
${brand ? `Brand context: ${brand}` : ''}
Style: ${concept.style}

Visual direction: ${concept.visual}
Typography direction: ${concept.typography}
Emotional strategy: ${concept.emotion}
References: ${concept.reference}

Execution standards:
- premium print-ad finish, not stock-photo generic
- realistic product fidelity from the reference image
- intentional composition with negative space for copy
- cinematic lighting and strong color grade
- legible headline typography
- no random extra logos, no misspelled small text, no duplicate products unless requested
- square 1:1 output`;
}

function conceptSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['concepts'],
    properties: {
      concepts: {
        type: 'array',
        minItems: 10,
        maxItems: 10,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'headline', 'tagline', 'visual', 'typography', 'emotion', 'reference', 'style'],
          properties: {
            name: { type: 'string' },
            headline: { type: 'string' },
            tagline: { type: 'string' },
            visual: { type: 'string' },
            typography: { type: 'string' },
            emotion: { type: 'string' },
            reference: { type: 'string' },
            style: {
              type: 'string',
              enum: [
                'Luxury Editorial',
                'Minimalist',
                'Cinematic',
                'Brutalist',
                'Retro/Archival',
                'Street/Urban',
                'Surrealist',
                'Documentary',
                'High Fashion',
                'Product Hero'
              ]
            }
          }
        }
      }
    }
  };
}
