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

if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`AdForge running at http://localhost:${port}`);
    if (!openAiKey) {
      console.warn('OPENAI_API_KEY is missing. Add it to .env before generating ads.');
    }
  });
}

export default app;