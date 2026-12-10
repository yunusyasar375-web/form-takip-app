import { Ionicons } from "@expo/vector-icons";
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform,
  ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View
} from 'react-native';
import { WebView } from 'react-native-webview';
import { s } from './styles';
import { formatTrDateTime, FormItem, LogItem, ProfileItem } from './helpers';
import { buildAutoFillPairs, CustomRule, parseDetectedFields } from './autofill';

export function SysTonesModal({ visible, toneType, tones, loading, selectedUri, onSwitchTab, onSelect, onClose }: {
  visible: boolean; toneType: number; tones: { title: string; uri: string }[]; loading: boolean; selectedUri: string;
  onSwitchTab: (t: number) => void; onSelect: (item: { title: string; uri: string }) => void; onClose: () => void;
}) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={s.modalBg}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={s.modalSheet}>
          <View style={s.dragHeader}><View style={s.dragPill} /><View style={s.modalTitleRow}><Text style={s.modalTitle}>📱 Telefonun Sistem Sesleri</Text><TouchableOpacity style={s.closeX} onPress={onClose}><Ionicons name="close" size={18} color="#94A3B8" /></TouchableOpacity></View></View>
          <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12 }}>
            {([[4, '⏰ Alarmlar'], [2, '🔔 Bildirimler'], [1, '📞 Zil Sesleri']] as [number, string][]).map(([tp, lbl]) => (
              <TouchableOpacity key={tp} style={[s.pill, { flex: 1, alignItems: 'center' }, toneType === tp && s.pillAct]} onPress={() => onSwitchTab(tp)}><Text style={s.btnTxtSm}>{lbl}</Text></TouchableOpacity>
            ))}
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: 36 }}>
            {loading ? <ActivityIndicator color="#3b82f6" style={{ marginTop: 20 }} /> :
              tones.length === 0 ? <Text style={{ color: '#64748b', textAlign: 'center', marginTop: 20 }}>Bu kategoride ses bulunamadı.</Text> :
                tones.map((item) => {
                  const active = selectedUri === item.uri;
                  return (
                    <TouchableOpacity key={item.uri} style={[s.logRow, active && { borderColor: '#3b82f6', backgroundColor: '#1d4ed822' }]} onPress={() => onSelect(item)}>
                      <Text style={{ color: active ? '#93c5fd' : '#f8fafc', fontSize: 14, fontWeight: '700', flex: 1 }}>{active ? '✓ ' : '🔊 '}{item.title}</Text>
                    </TouchableOpacity>
                  );
                })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export function ProfilesModal({ visible, profiles, onSave, onDelete, onClose }: {
  visible: boolean; profiles: ProfileItem[];
  onSave: (item: ProfileItem, isEdit: boolean) => void; onDelete: (id: string) => void; onClose: () => void;
}) {
  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState(''); const [fullName, setFullName] = useState('');
  const [idNo, setIdNo] = useState(''); const [email, setEmail] = useState('');
  const [phone, setPhone] = useState(''); const [extra, setExtra] = useState('');
  const [rules, setRules] = useState<CustomRule[]>([]);
  const [rMatch, setRMatch] = useState(''); const [rAns, setRAns] = useState('');

  const reset = () => { setEditId(null); setName(''); setFullName(''); setIdNo(''); setEmail(''); setPhone(''); setExtra(''); setRules([]); setRMatch(''); setRAns(''); };
  useEffect(() => { if (!visible) reset(); }, [visible]);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={s.modalBg}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={s.modalSheet}>
          <View style={s.dragHeader}><View style={s.dragPill} /><View style={s.modalTitleRow}><Text style={s.modalTitle}>👤 Profiller & Otomatik Kurallar</Text><TouchableOpacity style={s.closeX} onPress={onClose}><Ionicons name="close" size={18} color="#94A3B8" /></TouchableOpacity></View></View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 36 }}>
            <View style={s.subBox}>
              <Text style={s.label}>{editId ? 'Profili Düzenle' : 'Yeni Profil Oluştur'}</Text>
              <TextInput style={s.input} value={name} onChangeText={setName} placeholder="Profil Adı (Örn: Kendi Bilgilerim)" placeholderTextColor="#475569" />
              <TextInput style={s.input} value={fullName} onChangeText={setFullName} placeholder="Ad Soyad" placeholderTextColor="#475569" />
              <TextInput style={s.input} value={idNo} onChangeText={setIdNo} placeholder="T.C. / Öğrenci No" placeholderTextColor="#475569" />
              <TextInput style={s.input} value={email} onChangeText={setEmail} placeholder="E-posta" placeholderTextColor="#475569" autoCapitalize="none" />
              <TextInput style={s.input} value={phone} onChangeText={setPhone} placeholder="Telefon" placeholderTextColor="#475569" keyboardType="phone-pad" />
              <TextInput style={s.input} value={extra} onChangeText={setExtra} placeholder="Ek Bilgi / Not" placeholderTextColor="#475569" />
              <Text style={[s.label, { marginTop: 4 }]}>🎯 Özel Kurallar (Hangi Yazıya Ne Yazılsın?)</Text>
              <View style={{ flexDirection: 'row', gap: 6, marginBottom: 8 }}>
                <TextInput style={[s.input, { flex: 1, marginBottom: 0 }]} value={rMatch} onChangeText={setRMatch} placeholder="Soruda geçen" placeholderTextColor="#475569" />
                <TextInput style={[s.input, { flex: 1, marginBottom: 0 }]} value={rAns} onChangeText={setRAns} placeholder="Yazılacak" placeholderTextColor="#475569" />
                <TouchableOpacity style={[s.btnPriSm, { justifyContent: 'center' }]} onPress={() => {
                  if (!rMatch.trim() || !rAns.trim()) return;
                  setRules((p) => [...p, { id: 'r_' + Date.now().toString(36), match: rMatch.trim(), answer: rAns.trim() }]);
                  setRMatch(''); setRAns('');
                }}><Text style={s.btnActTxt}>+ Ekle</Text></TouchableOpacity>
              </View>
              {rules.map((r) => (
                <View key={r.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#0e1424', padding: 8, borderRadius: 8, marginBottom: 6 }}>
                  <Text style={{ color: '#cbd5e1', fontSize: 12, flex: 1 }}>"{r.match}" → <Text style={{ color: '#34d399', fontWeight: '700' }}>{r.answer}</Text></Text>
                  <TouchableOpacity onPress={() => setRules((p) => p.filter((x) => x.id !== r.id))}><Text style={{ color: '#fda4af', fontWeight: '800' }}>✕</Text></TouchableOpacity>
                </View>
              ))}
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                {editId && <TouchableOpacity style={[s.btnGlass, { flex: 1, alignItems: 'center' }]} onPress={reset}><Text style={s.btnTxt}>Vazgeç</Text></TouchableOpacity>}
                <TouchableOpacity style={[s.btnPri, { flex: 1, alignItems: 'center' }]} onPress={() => {
                  if (!name.trim()) { Alert.alert('Eksik', 'Profil adı zorunlu'); return; }
                  onSave({ id: editId || 'p_' + Date.now().toString(36), name: name.trim(), fullName: fullName.trim(), idNo: idNo.trim(), email: email.trim(), phone: phone.trim(), extra: extra.trim(), rules }, Boolean(editId));
                  reset();
                }}><Text style={s.btnTxt}>{editId ? 'Güncelle' : '+ Profili Kaydet'}</Text></TouchableOpacity>
              </View>
            </View>
            {profiles.map((p) => (
              <View key={p.id} style={s.subBox}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ color: '#fff', fontSize: 15, fontWeight: '800' }}>{p.name}</Text>
                  <View style={{ flexDirection: 'row', gap: 12 }}>
                    <TouchableOpacity onPress={() => { setEditId(p.id); setName(p.name); setFullName(p.fullName); setIdNo(p.idNo); setEmail(p.email); setPhone(p.phone); setExtra(p.extra); setRules(p.rules || []); }}><Ionicons name="create-outline" size={17} color="#93C5FD" /></TouchableOpacity>
                    <TouchableOpacity onPress={() => onDelete(p.id)}><Ionicons name="trash-outline" size={17} color="#FDA4AF" /></TouchableOpacity>
                  </View>
                </View>
                <Text style={{ color: '#94a3b8', fontSize: 12, marginTop: 4 }}>{[p.fullName, p.idNo, p.email, p.phone].filter(Boolean).join(' • ') || 'Bilgi yok'} {(p.rules?.length || 0) > 0 ? `• ${p.rules?.length} kural` : ''}</Text>
              </View>
            ))}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function FillHelperModal({ form, profiles, onQuickRule, onLaunch, onLaunchMany, onCopy, onClose }: { form: FormItem | null; profiles: ProfileItem[]; onQuickRule: (prof: ProfileItem, match: string, answer: string) => void; onLaunch: (form: FormItem, prof: ProfileItem, autoSubmit: boolean) => void; onLaunchMany?: (form: FormItem, profs: ProfileItem[], autoSubmit: boolean) => void; onCopy: (lbl: string, val: string) => void; onClose: () => void; }) { const [selIds, setSelIds] = useState<string[]>([]); const [qMatch, setQMatch] = useState(""); const [qAns, setQAns] = useState(""); const avail = form ? (() => { let ids: string[] = []; try { ids = JSON.parse(form.helper_profile_ids || "[]"); } catch {} return ids.length > 0 ? profiles.filter((p) => ids.includes(p.id)) : profiles; })() : []; useEffect(() => { setSelIds(avail.map((p) => p.id)); setQMatch(""); setQAns(""); }, [form?.id]); const selectedProfs = avail.filter((p) => selIds.includes(p.id)); const activeProfs = selectedProfs.length > 0 ? selectedProfs : avail.slice(0, 1); const selProf = activeProfs[0]; const plan = (form && selProf) ? buildAutoFillPairs(selProf, selProf.rules || [], form.detected_fields) : { pairs: [], hasQuestions: false }; const qs = form ? parseDetectedFields(form.detected_fields) : []; const toggleSel = (id: string) => setSelIds((prev) => prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]); const runBatch = (autoSub: boolean) => { if (!form || activeProfs.length === 0) return; if (onLaunchMany) onLaunchMany(form, activeProfs, autoSub); else onLaunch(form, activeProfs[0], autoSub); }; return (<Modal visible={!!form} animationType="slide" transparent onRequestClose={onClose}><KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={s.modalBg}><TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} /><View style={s.modalSheet}><View style={s.dragHeader}><View style={s.dragPill} /><View style={s.modalTitleRow}><Text style={s.modalTitle}>⚡ Otomatik Doldur: {form?.name}</Text><TouchableOpacity style={s.closeX} onPress={onClose}><Ionicons name="close" size={18} color="#94A3B8" /></TouchableOpacity></View></View><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 30 }}><Text style={s.label}>Profilleri Seç (Birden çok seçilebilir)</Text><ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}><View style={{ flexDirection: "row", gap: 8 }}>{avail.map((p) => { const on = activeProfs.some((x) => x.id === p.id); return (<TouchableOpacity key={p.id} style={[s.pill, on && s.pillAct]} onPress={() => toggleSel(p.id)}><Text style={s.btnTxtSm}>{on ? "✓ " : ""}{p.name}</Text></TouchableOpacity>); })}</View></ScrollView>{qs.length > 0 && selProf && (<View style={s.subBox}><Text style={s.label}>📋 Soruya Cevap Kuralı Ekle ({selProf.name})</Text><View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>{qs.map((q, idx) => (<TouchableOpacity key={idx} style={[s.pill, qMatch === q.title && s.pillAct]} onPress={() => setQMatch(q.title)}><Text style={s.btnTxtSm}>{q.title}</Text></TouchableOpacity>))}</View><View style={{ flexDirection: "row", gap: 6 }}><TextInput style={[s.input, { flex: 1, marginBottom: 0 }]} value={qMatch} onChangeText={setQMatch} placeholder="Soru yazısı" placeholderTextColor="#475569" /><TextInput style={[s.input, { flex: 1, marginBottom: 0 }]} value={qAns} onChangeText={setQAns} placeholder="Yazılacak cevap" placeholderTextColor="#475569" /><TouchableOpacity style={[s.btnPriSm, { justifyContent: "center" }]} onPress={() => { if (qMatch.trim() && qAns.trim()) { onQuickRule(selProf, qMatch.trim(), qAns.trim()); setQMatch(""); setQAns(""); } }}><Text style={s.btnActTxt}>Kaydet</Text></TouchableOpacity></View></View>)}{selProf && form && (<View style={s.subBox}><Text style={s.label}>🧪 Önizleme ({activeProfs.length} profil seçili)</Text>{activeProfs.map((sp) => { const cnt = buildAutoFillPairs(sp, sp.rules || [], form.detected_fields).pairs.length; return <Text key={sp.id} style={{ color: cnt > 0 ? "#6ee7b7" : "#fbbf24", fontSize: 12, marginBottom: 3 }}>• {sp.name}: {cnt} alan eşleşti</Text>; })}<View style={{ height: 6 }} />{plan.pairs.length === 0 ? <Text style={{ color: "#94a3b8", fontSize: 12, marginBottom: 8 }}>Eşleşen alan yok. Yukarıdan soru seçip cevap ekle.</Text> : plan.pairs.map((it, idx) => (<View key={idx} style={s.copyRow}><View style={{ flex: 1 }}><Text style={{ color: "#64748b", fontSize: 11 }}>{it.label} → "{it.question}"</Text><Text selectable style={{ color: "#34d399", fontSize: 14, fontWeight: "700" }}>{it.answer}</Text></View><TouchableOpacity style={s.btnSecSm} onPress={() => onCopy(it.label, it.answer)}><Ionicons name="copy-outline" size={15} color="#CBD5E1" /></TouchableOpacity></View>))}<TouchableOpacity style={[s.btnPri, { alignItems: "center", marginTop: 12 }]} onPress={() => runBatch(false)}><Ionicons name="open-outline" size={16} color="#fff" /><Text style={s.btnTxt}>Doldur ve Formu Aç ({activeProfs.length} profil)</Text></TouchableOpacity><TouchableOpacity style={[s.btnSecSm, { alignItems: "center", marginTop: 8, borderColor: "#10b98166", backgroundColor: "#10b98122" }]} onPress={() => runBatch(true)}><Ionicons name="sparkles" size={15} color="#6EE7B7" /><Text style={[s.btnActTxt, { color: "#6EE7B7" }]}>Otomatik Doldur ve Gönder ({activeProfs.length} profil)</Text></TouchableOpacity></View>)}</ScrollView></View></KeyboardAvoidingView></Modal>); } export function WebFillModal({ webFill, onSubmitted, onClose }: { webFill: { form: FormItem; prof: ProfileItem; url: string; script: string; idx?: number; total?: number } | null; onSubmitted: () => void; onClose: () => void; }) { const webRef = useRef<any>(null); const doneRef = useRef(false); useEffect(() => { doneRef.current = false; }, [webFill?.prof?.id, webFill?.idx]); const fireDone = () => { if (doneRef.current) return; doneRef.current = true; onSubmitted(); }; return (<Modal visible={!!webFill} animationType="slide" onRequestClose={onClose}><View style={s.screen}><View style={[s.header, { borderBottomWidth: 1, borderColor: "#1e293b", paddingBottom: 10 }]}><TouchableOpacity style={s.btnGlass} onPress={onClose}><Text style={s.btnTxt}>✕ Kapat</Text></TouchableOpacity><Text style={{ color: "#93c5fd", fontSize: 12, fontWeight: "700", flex: 1, textAlign: "center" }} numberOfLines={1}>{webFill ? ((webFill.total && webFill.total > 1 ? (webFill.idx || 1) + "/" + webFill.total + " • " : "") + webFill.prof.name) : ""}</Text><TouchableOpacity style={s.btnSecSm} onPress={() => webFill && webRef.current?.injectJavaScript(webFill.script)}><Text style={s.btnActTxt}>⚡</Text></TouchableOpacity><TouchableOpacity style={s.btnPriSm} onPress={fireDone}><Text style={s.btnActTxt}>✅ Kaydet</Text></TouchableOpacity></View>{webFill && (<WebView key={webFill.prof.id + "_" + (webFill.idx || 0)} ref={webRef} source={{ uri: webFill.url }} originWhitelist={["https://*"]} javaScriptEnabled injectedJavaScript={webFill.script} onLoadEnd={() => webRef.current?.injectJavaScript(webFill.script)} onMessage={(e) => { if (e.nativeEvent.data === "FORM_SUBMITTED") fireDone(); }} startInLoadingState renderLoading={() => <ActivityIndicator size="large" color="#3b82f6" style={{ position: "absolute", top: "45%", alignSelf: "center" }} />} />)}</View></Modal>); } export function LogsModal({ visible, logs, loading, onDeleteOne, onClearAll, onClose }: {
  visible: boolean; logs: LogItem[]; loading: boolean;
  onDeleteOne: (id: string) => void; onClearAll: () => void; onClose: () => void;
}) {
  const [tab, setTab] = useState<'STATUS' | 'SUBMISSION'>('SUBMISSION');
  const shown = logs.filter((l) => l.event_type === tab);
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={s.modalBg}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={s.modalSheet}>
          <View style={s.dragHeader}><View style={s.dragPill} /><View style={s.modalTitleRow}><Text style={s.modalTitle}>📜 Geçmiş & Başarılı Girişler</Text><TouchableOpacity style={s.closeX} onPress={onClose}><Ionicons name="close" size={18} color="#94A3B8" /></TouchableOpacity></View></View>
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
            <TouchableOpacity style={[s.pill, { flex: 1, alignItems: 'center' }, tab === 'SUBMISSION' && s.pillAct]} onPress={() => setTab('SUBMISSION')}><Ionicons name="checkmark-circle-outline" size={14} color={tab === "SUBMISSION" ? "#fff" : "#94A3B8"} /><Text style={s.btnTxtSm}>Girişler</Text></TouchableOpacity>
            <TouchableOpacity style={[s.pill, { flex: 1, alignItems: 'center' }, tab === 'STATUS' && s.pillAct]} onPress={() => setTab('STATUS')}><Ionicons name="pulse-outline" size={14} color={tab === "STATUS" ? "#fff" : "#94A3B8"} /><Text style={s.btnTxtSm}>Kontroller</Text></TouchableOpacity>
            <TouchableOpacity style={[s.pill, { borderColor: '#f43f5e55' }]} onPress={onClearAll}><Ionicons name="trash-outline" size={14} color="#FDA4AF" /><Text style={[s.btnTxtSm, { color: "#FDA4AF" }]}>Temizle</Text></TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: 36 }}>
            {loading ? <ActivityIndicator color="#3b82f6" style={{ marginTop: 20 }} /> :
              shown.length === 0 ? <Text style={{ color: '#64748b', textAlign: 'center', marginTop: 25 }}>Kayıt yok.</Text> :
                shown.map((l) => (
                  <View key={l.id} style={s.logRow}>
                    <View style={{ flex: 1 }}><Text style={{ color: '#f8fafc', fontSize: 13, fontWeight: '700' }}>{l.form_name}{l.profile_name ? ` • 👤 ${l.profile_name}` : ''}</Text><Text style={{ color: '#cbd5e1', fontSize: 12, marginTop: 2 }}>{l.message}</Text><Text style={{ color: '#64748b', fontSize: 11, marginTop: 3 }}>🕒 {formatTrDateTime(l.created_at)}</Text></View>
                    <TouchableOpacity style={[s.closeX, { borderColor: '#f43f5e44' }]} onPress={() => onDeleteOne(l.id)}><Ionicons name="trash-outline" size={15} color="#FDA4AF" /></TouchableOpacity>
                  </View>
                ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
