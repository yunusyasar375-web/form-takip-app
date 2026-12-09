export interface CustomRule { id: string; match: string; answer: string; }
export interface DetectedField { title: string; entryId?: string; req?: boolean; }
export interface FillPair { label: string; question: string; answer: string; entryId?: string; rxSource?: string; }

export function parseDetectedFields(raw?: string): DetectedField[] {
  try {
    const arr = JSON.parse(raw || '[]');
    if (!Array.isArray(arr)) return [];
    return arr.map((x) => typeof x === 'string' ? { title: x, entryId: '' } : { title: String(x?.title || ''), entryId: String(x?.entryId || ''), req: Boolean(x?.req) }).filter((x) => x.title);
  } catch { return []; }
}

export function buildAutoFillPairs(
  prof: { fullName: string; idNo: string; email: string; phone: string; extra: string },
  rules: CustomRule[],
  detectedJson?: string
): { pairs: FillPair[]; hasQuestions: boolean } {
  const fields = parseDetectedFields(detectedJson);
  const profDefs = [
    { label: 'Ad Soyad', answer: prof.fullName, rx: /(ad|soyad|isim|name|kişi|kisi|katılımcı|katilimci|başvuran|basvuran)/i },
    { label: 'Kimlik / Öğrenci No', answer: prof.idNo, rx: /(t\.?c\.?|tc|kimlik|öğrenci|ogrenci|sicil|okul no|pasaport|student)/i },
    { label: 'E-posta', answer: prof.email, rx: /(mail|e-posta|eposta|e posta|iletişim|iletisim)/i },
    { label: 'Telefon', answer: prof.phone, rx: /(tel|telefon|gsm|cep|numara|phone|whatsapp)/i },
    { label: 'Ek Bilgi', answer: prof.extra, rx: /(bölüm|bolum|fakülte|fakulte|sınıf|sinif|üniversite|universite|okul|adres|şehir|sehir|not|açıklama|aciklama|meslek|kurum)/i },
  ].filter((x) => Boolean((x.answer || '').trim()));
  const validRules = (rules || []).filter((r) => r.match.trim() && r.answer.trim());

  if (fields.length === 0) {
    return {
      pairs: [
        ...validRules.map((r) => ({ label: 'Kural: ' + r.match, question: r.match, answer: r.answer.trim() })),
        ...profDefs.map((p) => ({ label: p.label, question: p.label, answer: p.answer.trim(), rxSource: p.rx.source })),
      ],
      hasQuestions: false,
    };
  }
  const pairs: FillPair[] = [];
  for (const f of fields) {
    const qLower = f.title.toLowerCase();
    const rule = validRules.find((r) => qLower.includes(r.match.trim().toLowerCase()));
    if (rule) { pairs.push({ label: 'Özel Kural (' + rule.match + ')', question: f.title, answer: rule.answer.trim(), entryId: f.entryId }); continue; }
    const pMatch = profDefs.find((p) => p.rx.test(f.title));
    if (pMatch) pairs.push({ label: pMatch.label, question: f.title, answer: pMatch.answer.trim(), entryId: f.entryId, rxSource: pMatch.rx.source });
  }
  return { pairs, hasQuestions: true };
}

export function buildPrefilledUrl(rawUrl: string, pairs: FillPair[]): string {
  try {
    const u = new URL(rawUrl.trim());
    if (u.hostname.includes('docs.google.com') && u.pathname.includes('/forms')) {
      let added = false;
      for (const p of pairs) { if (p.entryId && p.answer) { u.searchParams.set('entry.' + p.entryId, p.answer); added = true; } }
      if (added) u.searchParams.set('usp', 'pp_url');
    }
    return u.toString();
  } catch { return rawUrl; }
}

export function buildWebViewFillScript(pairs: FillPair[], autoSubmit = false): string {
  const payload = JSON.stringify(pairs.map((p) => ({ q: p.question.toLowerCase(), a: p.answer, rx: p.rxSource || '' })));
  return `(function(){
    var pairs=${payload}, autoSub=${autoSubmit ? 'true' : 'false'}, sentSub=false;
    function setVal(el,val){
      try{
        var proto=el.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;
        var setter=Object.getOwnPropertyDescriptor(proto,'value');
        if(setter&&setter.set) setter.set.call(el,val); else el.value=val;
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
        el.dispatchEvent(new Event('blur',{bubbles:true}));
      }catch(e){}
    }
    function checkDone(){
      var t=(document.body.innerText||'').toLowerCase();
      if(t.indexOf('response has been recorded')!==-1||t.indexOf('yanıtınız kaydedildi')!==-1||t.indexOf('yanıtınız gönderildi')!==-1||t.indexOf('thank you')!==-1||t.indexOf('teşekkür')!==-1){
        if(window.ReactNativeWebView) window.ReactNativeWebView.postMessage('FORM_SUBMITTED');
      }
    }
    function runFill(){
      checkDone();
      var filled=0;
      var blocks=document.querySelectorAll('[role="listitem"], .Qr7Oae, [data-automation-id="questionItem"], .office-form-question');
      blocks.forEach(function(blk){
        var txt=(blk.innerText||'').toLowerCase();
        for(var i=0;i<pairs.length;i++){
          var p=pairs[i];
          if(txt.indexOf(p.q)===-1&&!(p.rx&&new RegExp(p.rx,'i').test(txt))) continue;
          var inp=blk.querySelector('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), textarea');
          if(inp&&!inp.value){ setVal(inp,p.a); filled++; break; }
          var opts=blk.querySelectorAll('[role="radio"], [role="checkbox"], label');
          for(var j=0;j<opts.length;j++){
            var ot=(opts[j].innerText||opts[j].getAttribute('aria-label')||'').trim().toLowerCase();
            if(ot&&ot.indexOf(p.a.toLowerCase())!==-1){ opts[j].click(); filled++; break; }
          }
          break;
        }
      });
      if(autoSub&&!sentSub&&filled>0){
        sentSub=true;
        setTimeout(function(){
          var btns=document.querySelectorAll('[jsname="M2UYVd"], button[data-automation-id="submitButton"], button[type="submit"], [role="button"], button');
          for(var k=0;k<btns.length;k++){
            var bt=(btns[k].innerText||btns[k].getAttribute('aria-label')||'').trim().toLowerCase();
            if(bt==='gönder'||bt==='submit'||bt==='yanıtı gönder'||bt.indexOf('submit')!==-1){ btns[k].click(); break; }
          }
          setTimeout(checkDone, 1800);
        }, 900);
      }
    }
    setTimeout(runFill,700); setTimeout(runFill,1800); setTimeout(checkDone,3500);
  })();true;`;
}
