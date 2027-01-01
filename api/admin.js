const https = require('https');

const SUPABASE_URL = process.env.SUPABASE_URL || "https://ovdvycumqsjgvlsickjy.supabase.co";
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_KEY ||
  "";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "";
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || "1373460992523647";
const WABA_ID = process.env.WABA_ID || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "1651591733131359";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

// Helper for Supabase REST requests
async function supabaseFetch(endpoint, method = 'GET', body = null) {
  const url = `${SUPABASE_URL}/rest/v1/${endpoint}`;
  const headers = {
    'apikey': SUPABASE_KEY,
    'Authorization': `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    'Prefer': 'return=representation'
  };

  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = https.request(parsed, { method, headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsedData = data ? JSON.parse(data) : null;
          resolve({ status: res.statusCode, data: parsedData });
        } catch (_) {
          resolve({ status: res.statusCode, data: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

// Clean and normalize phone numbers (e.g., 9211825699 -> 919211825699)
function normalizePhone(raw) {
  if (!raw) return '';
  let cleaned = String(raw).replace(/\D/g, '');
  if (cleaned.length === 10) {
    cleaned = '91' + cleaned;
  } else if (cleaned.length === 12 && cleaned.startsWith('91')) {
    // already valid
  } else if (cleaned.length === 11 && cleaned.startsWith('0')) {
    cleaned = '91' + cleaned.slice(1);
  }
  return cleaned;
}

module.exports = async (req, res) => {
  // Support both Express/Vercel and native Node http.ServerResponse
  if (!res.status) {
    res.status = (code) => { res.statusCode = code; return res; };
  }
  if (!res.json) {
    res.json = (data) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(data));
      return res;
    };
  }

  if (res.setHeader) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const action = req.query.action || req.body?.action;

  // 1. GET CONTACTS LIST WITH LATEST DELIVERY STATUS
  if (action === 'get_contacts' || (req.method === 'GET' && !action)) {
    try {
      const result = await supabaseFetch('customer_contacts?select=*&order=id.desc&limit=500');
      const countResult = await supabaseFetch('customer_contacts?select=count');
      const total = Array.isArray(countResult.data) ? countResult.data[0]?.count || 0 : (result.data?.length || 0);

      // Fetch latest WhatsApp delivery statuses logged by webhook
      const statusRes = await supabaseFetch('b2b_inquiries?select=sender_id,status,requirement,created_at&company_name=eq.whatsapp_status&order=id.desc&limit=1000');
      const statusMap = new Map();
      if (Array.isArray(statusRes.data)) {
        for (const row of statusRes.data) {
          const phone = normalizePhone(row.sender_id);
          if (phone && !statusMap.has(phone)) {
            statusMap.set(phone, {
              status: row.status || 'unknown',
              detail: row.requirement || '',
              at: row.created_at || ''
            });
          }
        }
      }

      const contacts = (Array.isArray(result.data) ? result.data : []).map(c => {
        const norm = normalizePhone(c.phone);
        const st = statusMap.get(norm);
        let delivery_state = 'not_sent';
        if (st) {
          if (st.status === 'status_read' || st.status === 'status_delivered' || st.status === 'status_sent') {
            delivery_state = st.status.replace('status_', '');
          } else if (st.status.startsWith('status_failed')) {
            delivery_state = 'failed';
          }
        }
        return {
          ...c,
          delivery_state,
          delivery_status: st?.status || 'not_sent',
          delivery_detail: st?.detail || ''
        };
      });

      return res.status(200).json({
        total,
        contacts
      });
    } catch (err) {
      return res.status(500).json({ error: String(err) });
    }
  }

  // 1B. BULK DELETE CONTACTS (BY IDS OR ALL)
  if (action === 'delete_contacts' && req.method === 'POST') {
    try {
      const { ids, deleteAll } = req.body || {};
      if (!SUPABASE_KEY) {
        return res.status(500).json({ success: false, error: 'SUPABASE_SERVICE_ROLE_KEY is missing.' });
      }

      let endpoint = '';
      if (deleteAll === true) {
        endpoint = 'customer_contacts?id=gt.0';
      } else if (Array.isArray(ids) && ids.length > 0) {
        const cleanIds = ids.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0);
        if (cleanIds.length === 0) {
          return res.status(400).json({ success: false, error: 'No valid contact IDs provided.' });
        }
        endpoint = `customer_contacts?id=in.(${cleanIds.join(',')})`;
      } else {
        return res.status(400).json({ success: false, error: 'Provide ids array or deleteAll: true.' });
      }

      const delRes = await supabaseFetch(endpoint, 'DELETE');
      if (delRes.status >= 200 && delRes.status < 300) {
        const deletedCount = Array.isArray(delRes.data) ? delRes.data.length : (deleteAll ? 'all' : ids.length);
        return res.status(200).json({ success: true, deleted: deletedCount });
      }
      return res.status(502).json({ success: false, error: `Supabase delete failed (${delRes.status})` });
    } catch (err) {
      return res.status(500).json({ success: false, error: String(err) });
    }
  }

  // 1C. FETCH APPROVED META MESSAGE TEMPLATES
  if (action === 'get_templates') {
    if (!WHATSAPP_TOKEN) {
      return res.status(500).json({
        success: false,
        error: 'WHATSAPP_TOKEN is missing in Vercel Environment Variables.'
      });
    }
    try {
      const metaUrl = `https://graph.facebook.com/v25.0/${WABA_ID}/message_templates?limit=100`;
      const metaRes = await new Promise((resolve, reject) => {
        const mReq = https.request(new URL(metaUrl), {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}` }
        }, (mRes) => {
          let str = '';
          mRes.on('data', d => str += d);
          mRes.on('end', () => resolve({ status: mRes.statusCode, body: str }));
        });
        mReq.on('error', reject);
        mReq.end();
      });

      const parsed = JSON.parse(metaRes.body || '{}');
      if (metaRes.status !== 200) {
        return res.status(502).json({
          success: false,
          error: parsed?.error?.message || `Meta API HTTP ${metaRes.status}`
        });
      }

      const templates = (parsed.data || []).map(t => {
        const comps = t.components || [];
        const headerComp = comps.find(c => c.type === 'HEADER');
        const headerImageUrl = (headerComp && headerComp.format === 'IMAGE')
          ? (headerComp.example?.header_handle?.[0] || '')
          : '';
        return {
          id: t.id,
          name: t.name,
          status: t.status,
          category: t.category,
          language: t.language,
          header_image_url: headerImageUrl,
          components: comps
        };
      });

      return res.status(200).json({
        success: true,
        waba_id: WABA_ID,
        templates
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  // 2. CSV BATCH UPLOAD WITH DEDUPLICATION
  if (action === 'upload_csv' && req.method === 'POST') {
    try {
      const rawContacts = req.body?.contacts || [];
      if (!Array.isArray(rawContacts) || rawContacts.length === 0) {
        return res.status(400).json({ error: 'No contacts provided in payload' });
      }

      // De-duplicate in incoming batch first
      const uniqueMap = new Map();
      for (const item of rawContacts) {
        const phone = normalizePhone(item.phone || item.mobile || item.number || item.contact);
        const name = (item.name || item.customer_name || 'Valued Customer').trim();
        const organization = (item.organization || item.company || item.school || '').trim();

        if (phone && phone.length >= 10 && !uniqueMap.has(phone)) {
          uniqueMap.set(phone, { name, phone, organization });
        }
      }

      const cleanList = Array.from(uniqueMap.values());
      let added = 0;
      let skipped = 0;

      // Upsert into Supabase with ON CONFLICT (phone) DO NOTHING
      for (const c of cleanList) {
        try {
          const insertRes = await supabaseFetch('customer_contacts', 'POST', c);
          if (insertRes.status === 201) {
            added++;
          } else {
            // Already exists / conflict
            skipped++;
          }
        } catch (_) {
          skipped++;
        }
      }

      const countResult = await supabaseFetch('customer_contacts?select=count');
      const totalDatabase = Array.isArray(countResult.data) ? countResult.data[0]?.count || 0 : added;

      return res.status(200).json({
        success: true,
        received_rows: rawContacts.length,
        unique_submitted: cleanList.length,
        new_added: added,
        existing_skipped: skipped,
        total_database: totalDatabase
      });
    } catch (err) {
      return res.status(500).json({ error: String(err) });
    }
  }

  // 3. DYNAMIC PROMPT-DRIVEN OCCASION, GREETING & IMAGE GENERATOR (ZERO HARDCODING)
  if (action === 'detect_occasion') {
    const today = req.body?.date || new Date().toISOString().slice(0, 10);
    const customOccasion = String(req.body?.custom_occasion || '').trim();
    const customPrompt = String(req.body?.custom_prompt || '').trim();

    if (!GEMINI_API_KEY) {
      return res.status(500).json({
        success: false,
        error: "GEMINI_API_KEY is not configured in Vercel Environment Variables."
      });
    }

    const promptInstruction = [
      customOccasion
        ? `Target occasion: "${customOccasion}".`
        : `Today's date is ${today}. Identify the nearest major Indian celebration (Hindu, Muslim, Sikh, Christian, or National).`,
      customPrompt
        ? `User instructions/theme: "${customPrompt}".`
        : `Tone: respectful, warm, dignified Indian business greeting.`,
      `Sender: "Sardar Guru Charan Singh Bedi & The Entire Family at Bedi Fashion™ (Faridabad & Noida)".`,
      `Return ONLY valid JSON with these exact keys:`,
      `{`,
      `  "occasion": "Short occasion title with 1 matching emoji",`,
      `  "greeting_note": "4-5 line WhatsApp greeting with matching festive emojis, ending with sender name",`,
      `  "image_prompt": "Detailed photorealistic greeting-card prompt depicting this specific occasion and user theme, warm festive lighting, dignified elder Sikh gentleman bareheaded in Namaste pose on tasteful cultural backdrop, no garbled text"`,
      `}`
    ].join("\n");

    try {
      // Step 1: Generate occasion, greeting note & image prompt with Gemini
      const textUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
      const textPayload = JSON.stringify({
        contents: [{ parts: [{ text: promptInstruction }] }],
        generationConfig: {
          maxOutputTokens: 600,
          responseMimeType: "application/json"
        }
      });

      const aiRes = await new Promise((resolve, reject) => {
        const aiReq = https.request(new URL(textUrl), {
          method: 'POST',
          timeout: 12000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(textPayload)
          }
        }, (r) => {
          let str = '';
          r.on('data', d => str += d);
          r.on('end', () => resolve({ status: r.statusCode, body: str }));
        });
        aiReq.on('timeout', () => aiReq.destroy(new Error('Gemini text generation timed out')));
        aiReq.on('error', reject);
        aiReq.write(textPayload);
        aiReq.end();
      });

      const parsed = JSON.parse(aiRes.body || '{}');
      if (aiRes.status !== 200) {
        return res.status(502).json({
          success: false,
          error: parsed?.error?.message || `Gemini API HTTP ${aiRes.status}`
        });
      }

      const rawText = (parsed?.candidates?.[0]?.content?.parts?.[0]?.text || '')
        .replace(/```json/g, '')
        .replace(/```/g, '')
        .trim();

      const resJson = JSON.parse(rawText);
      const imagePrompt = resJson.image_prompt || customPrompt || resJson.occasion;

      // Step 2: Generate image dynamically from imagePrompt using Gemini Image model
      let generatedImageUrl = "";
      let imageError = "";
      try {
        const imgUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
        const imgPayload = JSON.stringify({
          contents: [{ parts: [{ text: imagePrompt }] }],
          generationConfig: { responseModalities: ["IMAGE"] }
        });

        const imgRes = await new Promise((resolve, reject) => {
          const imgReq = https.request(new URL(imgUrl), {
            method: 'POST',
            timeout: 20000,
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(imgPayload)
            }
          }, (r) => {
            let str = '';
            r.on('data', d => str += d);
            r.on('end', () => resolve({ status: r.statusCode, body: str }));
          });
          imgReq.on('timeout', () => imgReq.destroy(new Error('Gemini image generation timed out')));
          imgReq.on('error', reject);
          imgReq.write(imgPayload);
          imgReq.end();
        });

        const imgParsed = JSON.parse(imgRes.body || '{}');
        if (imgRes.status === 200) {
          const parts = imgParsed?.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find(p => p?.inlineData?.data);
          if (imgPart) {
            const mime = imgPart.inlineData.mimeType || 'image/png';
            const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'png';
            const imgBuffer = Buffer.from(imgPart.inlineData.data, 'base64');
            const fileName = `festive_${Date.now()}.${ext}`;

            if (SUPABASE_KEY) {
              const uploadUrl = `${SUPABASE_URL}/storage/v1/object/broadcasts/${fileName}`;
              const uploadRes = await new Promise((resolve, reject) => {
                const upReq = https.request(new URL(uploadUrl), {
                  method: 'POST',
                  headers: {
                    'apikey': SUPABASE_KEY,
                    'Authorization': `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': mime,
                    'Content-Length': imgBuffer.length,
                    'x-upsert': 'true'
                  }
                }, (r) => {
                  let str = '';
                  r.on('data', d => str += d);
                  r.on('end', () => resolve({ status: r.statusCode, body: str }));
                });
                upReq.on('error', reject);
                upReq.write(imgBuffer);
                upReq.end();
              });

              if (uploadRes.status >= 200 && uploadRes.status < 300) {
                generatedImageUrl = `${SUPABASE_URL}/storage/v1/object/public/broadcasts/${fileName}`;
              } else {
                imageError = `Supabase Storage upload failed (${uploadRes.status})`;
              }
            } else {
              imageError = "SUPABASE_SERVICE_ROLE_KEY missing on Vercel (cannot upload generated image to storage).";
            }
          } else {
            imageError = "Image model returned no image data.";
          }
        } else {
          imageError = imgParsed?.error?.message || `Image model HTTP ${imgRes.status}`;
        }
      } catch (imgErr) {
        imageError = imgErr.message;
      }

      return res.status(200).json({
        success: true,
        occasion: resJson.occasion || customOccasion || "Festive Greetings",
        greeting_note: resJson.greeting_note || "",
        image_prompt: imagePrompt,
        image_url: generatedImageUrl,
        image_error: imageError || undefined
      });
    } catch (e) {
      return res.status(502).json({
        success: false,
        error: e.message
      });
    }
  }

  // 4. UPLOAD CUSTOM BROADCAST IMAGE TO SUPABASE STORAGE
  if (action === 'upload_broadcast_image' && req.method === 'POST') {
    try {
      const { filename, mimeType, base64 } = req.body || {};
      if (!base64) {
        return res.status(400).json({ success: false, error: 'Image data is required' });
      }
      if (!SUPABASE_KEY) {
        return res.status(500).json({ success: false, error: 'SUPABASE_SERVICE_ROLE_KEY is missing in Vercel Environment Variables' });
      }

      const safeMime = (mimeType && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(mimeType)) ? mimeType : 'image/jpeg';
      const ext = safeMime.includes('png') ? 'png' : safeMime.includes('webp') ? 'webp' : safeMime.includes('gif') ? 'gif' : 'jpg';
      const cleanName = String(filename || 'broadcast').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
      const storageName = `${cleanName}_${Date.now()}.${ext}`;
      const imgBuffer = Buffer.from(base64, 'base64');

      if (imgBuffer.length > 5 * 1024 * 1024) {
        return res.status(400).json({ success: false, error: 'Image must be 5 MB or smaller for WhatsApp delivery' });
      }

      const uploadUrl = `${SUPABASE_URL}/storage/v1/object/broadcasts/${storageName}`;
      const uploadRes = await new Promise((resolve, reject) => {
        const upReq = https.request(new URL(uploadUrl), {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': safeMime,
            'Content-Length': imgBuffer.length,
            'x-upsert': 'true'
          }
        }, (r) => {
          let str = '';
          r.on('data', d => str += d);
          r.on('end', () => resolve({ status: r.statusCode, body: str }));
        });
        upReq.on('error', reject);
        upReq.write(imgBuffer);
        upReq.end();
      });

      if (uploadRes.status >= 200 && uploadRes.status < 300) {
        const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/broadcasts/${storageName}`;
        return res.status(200).json({ success: true, image_url: publicUrl });
      }
      return res.status(502).json({
        success: false,
        error: `Supabase Storage upload failed (${uploadRes.status}): ${uploadRes.body}`
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }

  // 5. BROADCAST VIA META WHATSAPP TEMPLATE API (OR IN-WINDOW FALLBACK)
  if (action === 'broadcast' && req.method === 'POST') {
    const {
      templateName,
      templateLanguage,
      bodyParams,
      imageUrl,
      greetingNote,
      testPhone,
      selectedPhones
    } = req.body || {};

    if (!templateName && !greetingNote) {
      return res.status(400).json({ error: 'Select a Meta approved template (or provide greetingNote)' });
    }

    let recipients = [];
    if (testPhone) {
      recipients = [{ phone: normalizePhone(testPhone), name: 'Test User' }];
    } else if (Array.isArray(selectedPhones) && selectedPhones.length > 0) {
      recipients = selectedPhones.map(p => ({ phone: normalizePhone(p), name: 'Customer' })).filter(r => r.phone);
    } else {
      const contactsRes = await supabaseFetch('customer_contacts?select=phone,name');
      recipients = Array.isArray(contactsRes.data) ? contactsRes.data : [];
    }

    if (recipients.length === 0) {
      return res.status(400).json({ error: 'No recipients found to broadcast' });
    }

    let successCount = 0;
    let failCount = 0;
    let lastError = null;
    const acceptedWamids = [];

    if (!WHATSAPP_TOKEN) {
      return res.status(500).json({
        success: false,
        error: 'WHATSAPP_TOKEN is missing in Vercel Environment Variables. Add your Meta token in Vercel Settings -> Environment Variables and redeploy.'
      });
    }

    // If broadcasting a template with an IMAGE header and no imageUrl was passed, auto-fetch from Meta
    let resolvedImageUrl = imageUrl || '';
    if (templateName && !resolvedImageUrl) {
      try {
        const tplUrl = `https://graph.facebook.com/v25.0/${WABA_ID}/message_templates?name=${encodeURIComponent(templateName)}`;
        const tplRes = await new Promise((resolve) => {
          const tReq = https.request(new URL(tplUrl), {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}` }
          }, (tRes) => {
            let str = '';
            tRes.on('data', d => str += d);
            tRes.on('end', () => resolve({ status: tRes.statusCode, body: str }));
          });
          tReq.on('error', () => resolve({ status: 500, body: '{}' }));
          tReq.end();
        });
        if (tplRes.status === 200) {
          const tplParsed = JSON.parse(tplRes.body || '{}');
          const matchedTpl = (tplParsed.data || [])[0];
          const hComp = (matchedTpl?.components || []).find(c => c.type === 'HEADER' && c.format === 'IMAGE');
          if (hComp?.example?.header_handle?.[0]) {
            resolvedImageUrl = hComp.example.header_handle[0];
          }
        }
      } catch (_) {}
    }

    // Upload image to Meta Media API once so Meta never fails downloading scontent.whatsapp.net links asynchronously
    let resolvedMediaId = '';
    if (templateName && resolvedImageUrl) {
      try {
        const imgRes = await fetch(resolvedImageUrl);
        if (imgRes.ok) {
          const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
          const imgBuf = await imgRes.arrayBuffer();
          const form = new FormData();
          form.append('messaging_product', 'whatsapp');
          form.append('type', contentType);
          form.append('file', new Blob([imgBuf], { type: contentType }), 'template_header.jpg');

          const mediaUpload = await fetch(`https://graph.facebook.com/v25.0/${PHONE_NUMBER_ID}/media`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}` },
            body: form
          });
          if (mediaUpload.ok) {
            const mediaJson = await mediaUpload.json();
            if (mediaJson?.id) resolvedMediaId = mediaJson.id;
          }
        }
      } catch (_) {}
    }

    for (const r of recipients) {
      const toPhone = normalizePhone(r.phone);
      if (!toPhone) continue;

      const metaUrl = `https://graph.facebook.com/v25.0/${PHONE_NUMBER_ID}/messages`;
      let msgPayload;

      if (templateName) {
        const components = [];
        if (resolvedMediaId) {
          components.push({
            type: "header",
            parameters: [{ type: "image", image: { id: resolvedMediaId } }]
          });
        } else if (resolvedImageUrl) {
          components.push({
            type: "header",
            parameters: [{ type: "image", image: { link: resolvedImageUrl } }]
          });
        }
        if (Array.isArray(bodyParams) && bodyParams.length > 0) {
          components.push({
            type: "body",
            parameters: bodyParams.map(val => ({ type: "text", text: String(val) }))
          });
        }
        msgPayload = {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: toPhone,
          type: "template",
          template: {
            name: templateName,
            language: { code: templateLanguage || "en" },
            ...(components.length > 0 ? { components } : {})
          }
        };
      } else {
        msgPayload = imageUrl
          ? {
              messaging_product: "whatsapp",
              recipient_type: "individual",
              to: toPhone,
              type: "image",
              image: { link: imageUrl, caption: greetingNote }
            }
          : {
              messaging_product: "whatsapp",
              recipient_type: "individual",
              to: toPhone,
              type: "text",
              text: { body: greetingNote }
            };
      }

      try {
        const payloadStr = JSON.stringify(msgPayload);
        const metaRes = await new Promise((resolve) => {
          const req = https.request(new URL(metaUrl), {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payloadStr)
            }
          }, (res) => {
            let str = '';
            res.on('data', d => str += d);
            res.on('end', () => resolve({ status: res.statusCode, body: str }));
          });
          req.on('error', (err) => resolve({ status: 500, body: err.message }));
          req.write(payloadStr);
          req.end();
        });

        if (metaRes.status === 200) {
          successCount++;
          try {
            const parsedOk = JSON.parse(metaRes.body || '{}');
            const wamid = parsedOk?.messages?.[0]?.id;
            if (wamid) acceptedWamids.push(wamid);
          } catch (_) {}
        } else {
          failCount++;
          try {
            const parsedErr = JSON.parse(metaRes.body || '{}');
            lastError = parsedErr?.error?.message || `Meta HTTP ${metaRes.status}`;
          } catch (_) {
            lastError = metaRes.body || `Meta HTTP ${metaRes.status}`;
          }
        }
      } catch (err) {
        failCount++;
        lastError = err.message;
      }

      // Pace outbound Meta requests (120ms delay) to prevent #130429 burst rate-limit drops
      if (recipients.length > 1) {
        await new Promise(resolve => setTimeout(resolve, 120));
      }
    }

    return res.status(200).json({
      success: successCount > 0,
      sent: successCount,
      failed: failCount,
      total_recipients: recipients.length,
      wamids: acceptedWamids,
      error: failCount > 0 && successCount === 0 ? lastError : undefined
    });
  }

  // 5B. VERIFY REAL DELIVERY STATUS FROM SUPABASE WEBHOOK RECEIPTS
  if (action === 'check_delivery_status' && req.method === 'POST') {
    try {
      const wamids = Array.isArray(req.body?.wamids) ? req.body.wamids.filter(Boolean) : [];
      if (wamids.length === 0) {
        return res.status(400).json({ success: false, error: 'No wamids provided' });
      }

      const statusRes = await supabaseFetch('b2b_inquiries?select=sender_id,status,requirement,created_at&company_name=eq.whatsapp_status&order=id.desc&limit=600');
      const rows = Array.isArray(statusRes.data) ? statusRes.data : [];

      let delivered = 0;
      let read = 0;
      let failed = 0;
      let pending = 0;
      const failures = [];

      const rank = { status_read: 4, status_delivered: 3, status_sent: 1 };

      for (const wamid of wamids) {
        const matched = rows.filter(r => (r.requirement || '').includes(wamid));
        if (matched.length === 0) {
          pending++;
          continue;
        }
        // Prefer failed if any, else highest progress (read > delivered > sent)
        const failRow = matched.find(r => (r.status || '').startsWith('status_failed'));
        if (failRow) {
          failed++;
          failures.push({
            phone: failRow.sender_id,
            code: (failRow.status || '').replace('status_failed_', ''),
            detail: failRow.requirement
          });
          continue;
        }
        matched.sort((a, b) => (rank[b.status] || 0) - (rank[a.status] || 0));
        const best = matched[0].status;
        if (best === 'status_read') read++;
        else if (best === 'status_delivered') delivered++;
        else pending++;
      }

      return res.status(200).json({
        success: true,
        total: wamids.length,
        delivered,
        read,
        failed,
        pending,
        failures: failures.slice(0, 10)
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: String(err) });
    }
  }

  // 6. GET INSTITUTIONAL RFQS & NOTIFICATION STATS
  if (action === 'get_rfqs') {
    try {
      const result = await supabaseFetch('institutional_rfqs?select=*&order=created_at.desc&limit=150');
      const rows = Array.isArray(result.data) ? result.data : [];
      const newCount = rows.filter(r => (r.status || 'new').toLowerCase() === 'new').length;
      const totalQty = rows.reduce((sum, r) => sum + (Number(r.total_quantity) || 0), 0);

      return res.status(200).json({
        success: true,
        total: rows.length,
        new_count: newCount,
        total_quantity: totalQty,
        rfqs: rows,
        google_form_url: process.env.RFQ_FORM_URL || ''
      });
    } catch (err) {
      return res.status(500).json({ error: String(err) });
    }
  }

  // 7. UPDATE RFQ STATUS (e.g., 'new', 'in_review', 'quoted', 'dispatched', 'completed')
  if (action === 'update_rfq_status' && req.method === 'POST') {
    try {
      const id = req.body?.id;
      const newStatus = String(req.body?.status || 'in_review').slice(0, 48);
      if (!id) {
        return res.status(400).json({ error: 'Missing RFQ id' });
      }

      const updateRes = await supabaseFetch(`institutional_rfqs?id=eq.${id}`, 'PATCH', { status: newStatus });
      return res.status(200).json({
        success: true,
        id,
        status: newStatus,
        updated: updateRes.status >= 200 && updateRes.status < 300
      });
    } catch (err) {
      return res.status(500).json({ error: String(err) });
    }
  }

  return res.status(400).json({ error: 'Invalid action or method' });
};
