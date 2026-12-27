const https = require('https');

const SUPABASE_URL = process.env.SUPABASE_URL || "https://ovdvycumqsjgvlsickjy.supabase.co";
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_KEY ||
  "";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "";
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || "1373460992523647";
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

  // 1. GET CONTACTS LIST
  if (action === 'get_contacts' || (req.method === 'GET' && !action)) {
    try {
      const result = await supabaseFetch('customer_contacts?select=*&order=id.desc&limit=200');
      const countResult = await supabaseFetch('customer_contacts?select=count');
      const total = Array.isArray(countResult.data) ? countResult.data[0]?.count || 0 : (result.data?.length || 0);

      return res.status(200).json({
        total,
        contacts: Array.isArray(result.data) ? result.data : []
      });
    } catch (err) {
      return res.status(500).json({ error: String(err) });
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

  // 3. DETECT OCCASION & GENERATE 4-5 LINE GREETING NOTE
  if (action === 'detect_occasion') {
    const today = req.body?.date || new Date().toISOString().slice(0, 10);
    const customOccasion = String(req.body?.custom_occasion || '').trim();
    const fallbackOccasion = customOccasion || "Auspicious Festive Greetings ✨";

    const DEFAULT_FESTIVE_IMAGE = "https://ovdvycumqsjgvlsickjy.supabase.co/storage/v1/object/public/broadcasts/diwali_greeting_bedi_fashion.jpg";
    const buildFallbackNote = (occ) =>
      `✨ *${occ} | Festive Greetings from Bedi Fashion™* ✨\n\n` +
      `🙏 Warmest wishes on the auspicious occasion of ${occ} to you and your beloved family!\n` +
      `🌟 May this celebration bring boundless joy, prosperity, peace, and vibrant health.\n` +
      `🌸 We deeply cherish your trusted relationship with us since 1987.\n\n` +
      `*With sincere respect, warm prayers & festive regards,*\n` +
      `*Sardar Guru Charan Singh Bedi & The Entire Family at Bedi Fashion™ (Faridabad & Noida)* 🇮🇳🙏`;

    const prompt = customOccasion
      ? `Occasion: "${customOccasion}". Write an authentic, respectful 4-5 line festive greeting in Indian business English with celebratory emojis matching ${customOccasion}. Represent the sender as "Sardar Guru Charan Singh Bedi & The Entire Family at Bedi Fashion™ (Faridabad & Noida)". Express heartfelt prayers for prosperity, health, and family happiness. Return ONLY valid JSON: { "occasion": "${customOccasion}", "greeting_note": "4-5 line note", "image_url": "${DEFAULT_FESTIVE_IMAGE}" }`
      : `Today's date is ${today}. Identify the nearest major Indian celebration (Hindu, Muslim, Sikh, Christian, or National). Write a respectful, warm 4-5 line greeting note with matching festive emojis representing "Sardar Guru Charan Singh Bedi & The Entire Family at Bedi Fashion™ (Faridabad & Noida)". Return ONLY valid JSON: { "occasion": "Festival Name", "greeting_note": "4-5 line note with emojis", "image_url": "${DEFAULT_FESTIVE_IMAGE}" }`;

    if (!GEMINI_API_KEY) {
      return res.status(200).json({
        occasion: fallbackOccasion,
        image_url: DEFAULT_FESTIVE_IMAGE,
        greeting_note: buildFallbackNote(fallbackOccasion),
        warning: "GEMINI_API_KEY is not configured in Vercel Environment Variables."
      });
    }

    try {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
      const payload = JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: 500,
          responseMimeType: "application/json",
          thinkingConfig: { thinkingBudget: 0 }
        }
      });

      const aiRes = await new Promise((resolve, reject) => {
        const aiReq = https.request(new URL(geminiUrl), {
          method: 'POST',
          timeout: 9000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload)
          }
        }, (r) => {
          let str = '';
          r.on('data', d => str += d);
          r.on('end', () => resolve({ status: r.statusCode, body: str }));
        });
        aiReq.on('timeout', () => aiReq.destroy(new Error('Gemini request timed out')));
        aiReq.on('error', reject);
        aiReq.write(payload);
        aiReq.end();
      });

      const parsed = JSON.parse(aiRes.body || '{}');
      const text = (parsed?.candidates?.[0]?.content?.parts?.[0]?.text || '')
        .replace(/```json/g, '')
        .replace(/```/g, '')
        .trim();

      let resJson = {};
      try {
        resJson = JSON.parse(text);
      } catch (_) {
        resJson = {
          occasion: fallbackOccasion,
          image_url: DEFAULT_FESTIVE_IMAGE,
          greeting_note: text || buildFallbackNote(fallbackOccasion)
        };
      }

      if (!resJson.occasion) resJson.occasion = fallbackOccasion;
      if (!resJson.greeting_note) resJson.greeting_note = buildFallbackNote(resJson.occasion);
      if (!resJson.image_url || resJson.image_url.startsWith('/images/')) {
        resJson.image_url = DEFAULT_FESTIVE_IMAGE;
      }

      return res.status(200).json(resJson);
    } catch (e) {
      return res.status(200).json({
        occasion: fallbackOccasion,
        image_url: DEFAULT_FESTIVE_IMAGE,
        greeting_note: buildFallbackNote(fallbackOccasion),
        warning: e.message
      });
    }
  }

  // 4. BROADCAST FESTIVE GREETINGS VIA META WHATSAPP API
  if (action === 'broadcast' && req.method === 'POST') {
    const { imageUrl, greetingNote, testPhone } = req.body || {};

    if (!greetingNote) {
      return res.status(400).json({ error: 'Greeting note is required' });
    }

    let recipients = [];
    if (testPhone) {
      recipients = [{ phone: normalizePhone(testPhone), name: 'Test User' }];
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

    if (!WHATSAPP_TOKEN) {
      return res.status(500).json({
        success: false,
        error: 'WHATSAPP_TOKEN is missing in Vercel Environment Variables. Add your Meta token in Vercel Settings -> Environment Variables and redeploy.'
      });
    }

    for (const r of recipients) {
      const toPhone = normalizePhone(r.phone);
      if (!toPhone) continue;

      const metaUrl = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;
      const msgPayload = imageUrl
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
    }

    return res.status(200).json({
      success: successCount > 0,
      sent: successCount,
      failed: failCount,
      total_recipients: recipients.length,
      error: failCount > 0 && successCount === 0 ? lastError : undefined
    });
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
