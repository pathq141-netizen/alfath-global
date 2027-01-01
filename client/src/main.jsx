
import React, { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { createRoot } from 'react-dom/client';
import {
  MessageCircle, Users, Video, Info, CircleUser, Search,
  Plus, ArrowLeft, Phone, Video as VideoIcon, Paperclip,
  Send, MoreVertical, Moon, Sun, LogOut, Lock, User,
  Eye, EyeOff, RefreshCw, Mic, Square
} from 'lucide-react';
import './style.css';

const API_URL = (
  import.meta.env.VITE_API_URL ||
  'https://alfath-global.kiospanel.my.id'
).replace(/\/$/, '');

async function apiRequest(path, options = {}) {
  let response;

  try {
    response = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: {
        ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(options.headers || {})
      }
    });
  } catch (cause) {
    if (cause?.name === 'AbortError') throw cause;

    const error = new Error(
      'Koneksi ke server terputus. Periksa internet lalu coba lagi.'
    );
    error.code = 'NETWORK_ERROR';
    error.cause = cause;
    throw error;
  }

  // Jangan menganggap semua respons server selalu JSON. Gateway dan
  // middleware rate-limit kadang mengirim teks/HTML. Pembacaan body juga
  // ditangani karena koneksi dapat terputus setelah header diterima.
  let raw;
  try {
    raw = await response.text();
  } catch (cause) {
    if (cause?.name === 'AbortError') throw cause;

    const error = new Error(
      'Koneksi terputus saat menerima jawaban server. Coba periksa status akun sebelum mengulang pendaftaran.'
    );
    error.code = 'NETWORK_ERROR';
    error.cause = cause;
    throw error;
  }

  let data = {};

  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = {};
    }
  }

  if (!response.ok) {
    let fallbackMessage;

    if (response.status === 429) {
      fallbackMessage = 'Terlalu banyak percobaan. Tunggu beberapa saat sebelum mencoba lagi.';
    } else if ([502, 503, 504].includes(response.status)) {
      fallbackMessage = 'Server sedang tidak stabil. Coba lagi beberapa saat lagi.';
    } else if (response.status >= 500) {
      fallbackMessage = `Server mengalami gangguan (HTTP ${response.status}). Coba lagi beberapa saat lagi.`;
    } else {
      fallbackMessage = `Permintaan tidak berhasil (HTTP ${response.status}). Periksa data lalu coba lagi.`;
    }

    const error = new Error(data.message || data.error || fallbackMessage);
    error.status = response.status;
    error.code = data.code;
    throw error;
  }

  return data;
}

function App() {
  const [token, setToken] = useState(
    () => sessionStorage.getItem('alfath_token')
  );

  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState('login');
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);

  const [page, setPage] = useState('Beranda');
  const [chat, setChat] = useState(null);
  const [dark, setDark] = useState(false);
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState('');

  const [groups, setGroups] = useState([]);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsError, setGroupsError] = useState('');
  const [groupCreateOpen, setGroupCreateOpen] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupDescription, setGroupDescription] = useState('');
  const [groupSubmitting, setGroupSubmitting] = useState(false);
  const [groupMemberQuery, setGroupMemberQuery] = useState('');
  const [groupMemberResults, setGroupMemberResults] = useState([]);
  const [groupMemberSearchLoading, setGroupMemberSearchLoading] = useState(false);
  const [groupManageBusy, setGroupManageBusy] = useState(false);
  const [groupManageError, setGroupManageError] = useState('');
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [memberMenuId, setMemberMenuId] = useState(null);
  const [groupEditName, setGroupEditName] = useState('');
  const [groupEditDescription, setGroupEditDescription] = useState('');
  const [groupSaving, setGroupSaving] = useState(false);
  const [maxActiveGroups, setMaxActiveGroups] = useState(10);
  const groupAvatarInputRef = useRef(null);


  const [msg, setMsg] = useState('');
  const [messages, setMessages] = useState([]);
  const [messagesReloadKey, setMessagesReloadKey] = useState(0);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState('');
  const [sending, setSending] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const socketRef = useRef(null);
  const peerRef = useRef(null);
  const localStreamRef = useRef(null);
  const pendingIceRef = useRef([]);
  const [call, setCall] = useState(null);
  const callRef = useRef(null);
  callRef.current = call;
  const [callError, setCallError] = useState('');
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [callMinimized, setCallMinimized] = useState(false);
  const [callPosition, setCallPosition] = useState(null);
  const callDragRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const [audioBlocked, setAudioBlocked] = useState(false);

  async function playRemoteAudio(stream) {
    const audio = remoteAudioRef.current;
    if (!audio || !stream) return;

    if (audio.srcObject !== stream) audio.srcObject = stream;

    try {
      await audio.play();
      setAudioBlocked(false);
    } catch (error) {
      console.warn('Remote audio playback blocked:', error);
      setAudioBlocked(true);
    }
  }

  async function enableRemoteAudio() {
    const audio = remoteAudioRef.current;
    if (!audio) return;

    try {
      await audio.play();
      setAudioBlocked(false);
    } catch (error) {
      console.warn('Manual audio playback failed:', error);
      setAudioBlocked(true);
    }
  }
  const localVideoRef = useRef(null);
  const attachmentInputRef = useRef(null);
  const recorderRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const [recordingVoice, setRecordingVoice] = useState(false);

  useEffect(() => {
    if (call?.mode === 'video' && localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
    if (remoteVideoRef.current && peerRef.current?.getReceivers) {
      const stream = new MediaStream(peerRef.current.getReceivers().map(receiver => receiver.track).filter(Boolean));
      if (stream.getTracks().length) remoteVideoRef.current.srcObject = stream;
    }
  }, [call, callMinimized]);

  function stopCallMedia() {
    if (peerRef.current) { peerRef.current.close(); peerRef.current = null; }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop());
      localStreamRef.current = null;
    }
    pendingIceRef.current = [];
  }

  function finishCall(notify = true) {
    if (notify && call?.callId) socketRef.current?.emit('call:end', { callId: call.callId });
    stopCallMedia();
    setCall(null); setCallError(''); setMuted(false); setCameraOff(false);
    setCallMinimized(false);
    setAudioBlocked(false);
  }

  async function getCallMedia(mode) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: mode === 'video' ? { facingMode: 'user' } : false
    });
    localStreamRef.current = stream;
    if (localVideoRef.current && mode === 'video') localVideoRef.current.srcObject = stream;
    return stream;
  }

  function makePeer(callId, mode) {
    const peer = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        ...(import.meta.env.VITE_TURN_URL ? [{
          urls: import.meta.env.VITE_TURN_URL,
          username: import.meta.env.VITE_TURN_USERNAME || '',
          credential: import.meta.env.VITE_TURN_CREDENTIAL || ''
        }] : [])
      ]
    });
    peerRef.current = peer;
    localStreamRef.current?.getTracks().forEach(track => peer.addTrack(track, localStreamRef.current));
    peer.onicecandidate = event => {
      if (event.candidate) socketRef.current?.emit('call:ice', { callId, candidate: event.candidate });
    };
    peer.ontrack = event => {
      const stream = event.streams[0] || new MediaStream([event.track]);

      if (remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = stream;
      }

      if (event.track.kind === 'audio') {
        playRemoteAudio(stream);
        event.track.onunmute = () => playRemoteAudio(stream);
      }
    };
    peer.onconnectionstatechange = () => {
      const state = peer.connectionState;

      if (state === 'connected') {
        setCall(previous => previous && previous.callId === callId
          ? { ...previous, status: 'active' }
          : previous);
        setCallError('');
      } else if (['failed', 'disconnected'].includes(state)) {
        setCall(previous => previous && previous.callId === callId
          ? { ...previous, status: 'connecting' }
          : previous);
        setCallError(
          state === 'failed'
            ? 'Koneksi panggilan gagal. Coba hubungi kembali.'
            : 'Koneksi panggilan terputus. Sedang menunggu koneksi kembali.'
        );
      }
    };
    return peer;
  }

  async function startCall(mode) {
    if (!chat?.id || !socketRef.current || call) return;
    try {
      setCallError('');
      const callId = crypto.randomUUID();
      setCall({ callId, mode, status: 'calling', direction: 'outgoing', name: chat.name, username: chat.username });
      await getCallMedia(mode);
      socketRef.current.emit('call:invite', { to: chat.id, mode, callId });
    } catch (error) {
      finishCall(false);
      setCallError(error.message || 'Izin mikrofon/kamera diperlukan untuk melakukan panggilan.');
    }
  }

  async function acceptCall() {
    if (!call || call.direction !== 'incoming') return;
    try {
      await getCallMedia(call.mode);
      socketRef.current?.emit('call:accept', { callId: call.callId });
      setCall(previous => ({ ...previous, status: 'connecting' }));
    } catch (error) {
      socketRef.current?.emit('call:reject', { callId: call.callId });
      finishCall(false);
      setCallError(error.message || 'Izin mikrofon/kamera ditolak.');
    }
  }

  function toggleMute() {
    const next = !muted;
    localStreamRef.current?.getAudioTracks().forEach(track => { track.enabled = !next; });
    setMuted(next);
  }

  function toggleCamera() {
    const next = !cameraOff;
    localStreamRef.current?.getVideoTracks().forEach(track => { track.enabled = !next; });
    setCameraOff(next);
  }

  useEffect(() => {
    if (!token) return;
    const socket = io(API_URL, { auth: { token }, transports: ['websocket', 'polling'] });
    socketRef.current = socket;
    socket.on('connect_error', error => setCallError(error.message === 'UNAUTHORIZED' ? 'Sesi panggilan berakhir. Login ulang.' : 'Server panggilan tidak dapat dihubungi.'));
    socket.on('call:incoming', data => {
      // Jangan menolak panggilan atas nama perangkat lain.
      if (callRef.current || peerRef.current) return;

      setCallError('');
      setCall({
        callId: data.callId,
        mode: data.mode,
        status: 'ringing',
        direction: 'incoming',
        name: data.username,
        username: data.username
      });
      setCallMinimized(false);
    });

    socket.on('call:claimed', data => {
      if (callRef.current?.callId === data.callId) {
        finishCall(false);
      }
    });
    socket.on('call:ringing', () => setCall(previous => previous ? { ...previous, status: 'ringing' } : previous));
    socket.on('call:busy', data => { finishCall(false); setCallError(data.message || 'Pengguna sedang dalam panggilan lain.'); });
    socket.on('call:unavailable', data => { finishCall(false); setCallError(data.message || 'Pengguna sedang tidak online.'); });
    socket.on('call:rejected', () => { finishCall(false); setCallError('Panggilan ditolak.'); });
    socket.on('call:ended', data => {
      finishCall(false);

      if (data?.reason === 'timeout') {
        setCallError('Panggilan tidak dijawab.');
      } else if (data?.reason === 'disconnect') {
        setCallError('Panggilan berakhir karena koneksi terputus.');
      }
    });
    socket.on('call:accepted', async data => {
      try {
        if (!callRef.current || callRef.current.callId !== data.callId) return;
        setCall(previous => previous ? { ...previous, status: 'connecting' } : previous);
        const peer = makePeer(data.callId, callRef.current.mode);
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        socket.emit('call:offer', { callId: data.callId, offer });
      } catch (error) { setCallError(error.message); }
    });
    socket.on('call:offer', async data => {
      try {
        if (!callRef.current || callRef.current.callId !== data.callId || callRef.current.direction !== 'incoming') return;
        const peer = makePeer(data.callId, callRef.current.mode);
        await peer.setRemoteDescription(new RTCSessionDescription(data.offer));
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        await Promise.all(pendingIceRef.current.map(candidate => peer.addIceCandidate(new RTCIceCandidate(candidate))));
        pendingIceRef.current = [];
        socket.emit('call:answer', { callId: data.callId, answer });

      } catch (error) { setCallError(error.message); }
    });
    socket.on('call:answer', async data => {
      try {
        if (peerRef.current && callRef.current?.callId === data.callId) {
          await peerRef.current.setRemoteDescription(new RTCSessionDescription(data.answer));
          await Promise.all(pendingIceRef.current.map(candidate => peerRef.current.addIceCandidate(new RTCIceCandidate(candidate))));
          pendingIceRef.current = [];

        }
      } catch (error) { setCallError(error.message); }
    });
    socket.on('call:ice', async data => {
      try {
        if (
          !callRef.current ||
          callRef.current.callId !== data.callId
        ) return;

        // Candidate bisa tiba sebelum RTCPeerConnection dibuat.
        if (!peerRef.current || !peerRef.current.remoteDescription) {
          pendingIceRef.current.push(data.candidate);
        } else {
          await peerRef.current.addIceCandidate(
            new RTCIceCandidate(data.candidate)
          );
        }
      } catch {}
    });
    return () => { socket.disconnect(); socketRef.current = null; stopCallMedia(); };
  }, [token]);


  async function loadGroups() {
    if (!token) return;
    setGroupsLoading(true);
    setGroupsError('');
    try {
      const data = await apiRequest('/api/groups', {
        headers: { Authorization: `Bearer ${token}` }
      });
      setGroups(Array.isArray(data.groups) ? data.groups : []);
      if (Number.isInteger(data.max_active_groups) && data.max_active_groups > 0) {
        setMaxActiveGroups(data.max_active_groups);
      }
    } catch (error) {
      setGroupsError(error.message || 'Daftar grup gagal dimuat.');
    } finally {
      setGroupsLoading(false);
    }
  }

  // Sinkronisasi grup melalui socket yang sudah digunakan aplikasi.
  // Tidak membuat koneksi baru dan tidak menggunakan polling.
  useEffect(() => {
    if (!token) return;

    const socket = socketRef.current;
    if (!socket) return;

    if (page === 'Grup') void loadGroups();

    const handleGroupUpdated = payload => {
      if (page === 'Grup') void loadGroups();

      if (
        chat?.kind === 'group' &&
        chat.id &&
        payload?.id === chat.id
      ) {
        void refreshGroup(chat.id, false);
      }
    };

    const handleGroupRemoved = payload => {
      if (
        chat?.kind === 'group' &&
        chat.id &&
        payload?.id === chat.id
      ) {
        backToHome();
        setGroups(previous =>
          previous.filter(group => group.id !== payload.id)
        );
        setGroupMemberQuery('');
        setGroupMemberResults([]);
      }

      if (page === 'Grup') void loadGroups();
    };

    socket.on('group:updated', handleGroupUpdated);
    socket.on('group:removed', handleGroupRemoved);

    return () => {
      socket.off('group:updated', handleGroupUpdated);
      socket.off('group:removed', handleGroupRemoved);
    };
  }, [page, token, chat?.id, chat?.kind]);

  async function createGroup(event) {
    event.preventDefault();
    if (groupSubmitting) return;

    setGroupSubmitting(true);
    setGroupsError('');

    try {
      await apiRequest('/api/groups', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: groupName.trim(),
          description: groupDescription.trim()
        })
      });

      setGroupName('');
      setGroupDescription('');
      setGroupCreateOpen(false);
      await loadGroups();
    } catch (error) {
      setGroupsError(error.message || 'Grup gagal dibuat.');
    } finally {
      setGroupSubmitting(false);
    }
  }

  async function runGroupMemberAction(path, method, body, successMessage) {
    if (!chat?.id || chat.kind !== 'group' || groupManageBusy) return;

    setGroupManageBusy(true);
    setGroupManageError('');

    try {
      await apiRequest(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });

      setGroupManageError('');
      if (successMessage) {
        setGroupManageError(successMessage);
      }

      setGroupMemberQuery('');
      setGroupMemberResults([]);

      await refreshGroup(chat.id, false);
      if (page === 'Grup') void loadGroups();
    } catch (error) {
      setGroupManageError(error.message || 'Aksi pengelolaan grup gagal.');
    } finally {
      setGroupManageBusy(false);
    }
  }

  function addGroupMember(user) {
    if (!user?.id) return;

    void runGroupMemberAction(
      `/api/groups/${chat.id}/members`,
      'POST',
      { userId: user.id },
      'Anggota berhasil ditambahkan.'
    );
  }

  function removeGroupMember(member) {
    if (!member?.id || member.role === 'owner') return;

    const name = member.display_name || member.username || 'anggota ini';
    if (!window.confirm(`Keluarkan ${name} dari grup?`)) return;

    void runGroupMemberAction(
      `/api/groups/${chat.id}/members/${member.id}`,
      'DELETE',
      null,
      'Anggota berhasil dikeluarkan.'
    );
  }

  function changeGroupMemberRole(member) {
    if (!member?.id || chat?.myRole !== 'owner') return;

    const nextRole = member.role === 'admin' ? 'member' : 'admin';
    const name = member.display_name || member.username || 'anggota ini';

    if (!window.confirm(
      `${nextRole === 'admin' ? 'Jadikan' : 'Turunkan'} ${name} sebagai ${nextRole}?`
    )) return;

    void runGroupMemberAction(
      `/api/groups/${chat.id}/members/${member.id}/role`,
      'PATCH',
      { role: nextRole },
      'Role anggota berhasil diperbarui.'
    );
  }

  function transferGroupOwner(member) {
    if (!member?.id || chat?.myRole !== 'owner') return;

    const name = member.display_name || member.username || 'anggota ini';

    if (!window.confirm(
      `Transfer kepemilikan grup kepada ${name}? Kamu akan menjadi admin.`
    )) return;

    void runGroupMemberAction(
      `/api/groups/${chat.id}/owner`,
      'PATCH',
      { userId: member.id },
      'Kepemilikan grup berhasil ditransfer.'
    );
  }


  async function saveGroupInfo(event) {
    event.preventDefault();
    if (!chat?.id || groupSaving) return;
    setGroupSaving(true);
    setGroupManageError('');
    try {
      const data = await apiRequest(`/api/groups/${chat.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: groupEditName.trim(),
          description: groupEditDescription.trim()
        })
      });
      setChat(previous => previous?.id === chat.id
        ? { ...previous, name: data.group.name, description: data.group.description }
        : previous);
      setGroupManageError('Info grup berhasil diperbarui.');
      if (page === 'Grup') void loadGroups();
    } catch (error) {
      setGroupManageError(error.message || 'Info grup gagal diperbarui.');
    } finally {
      setGroupSaving(false);
    }
  }

  async function uploadGroupAvatar(file) {
    if (!file || !chat?.id || groupSaving) return;
    if (!file.type.startsWith('image/')) {
      setGroupManageError('Pilih file gambar untuk foto grup.');
      return;
    }
    const body = new FormData();
    body.append('avatar', file);
    setGroupSaving(true);
    setGroupManageError('');
    try {
      const data = await apiRequest(`/api/groups/${chat.id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body
      });
      setChat(previous => previous?.id === chat.id
        ? { ...previous, avatar_url: data.group.avatar_url }
        : previous);
      setGroupManageError('Foto grup berhasil diperbarui.');
      if (page === 'Grup') void loadGroups();
    } catch (error) {
      setGroupManageError(error.message || 'Foto grup gagal diperbarui.');
    } finally {
      setGroupSaving(false);
      if (groupAvatarInputRef.current) groupAvatarInputRef.current.value = '';
    }
  }

  async function toggleGroupClosed() {
    if (!chat?.id || groupManageBusy || !['owner', 'admin'].includes(chat.myRole)) return;
    const closed = !chat.closedAt;
    setGroupManageBusy(true);
    setGroupManageError('');
    setGroupMenuOpen(false);
    try {
      const data = await apiRequest(`/api/groups/${chat.id}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ closed })
      });
      setChat(previous => previous?.id === chat.id
        ? { ...previous, closedAt: data.closed_at || null }
        : previous);
      setGroupManageError(data.message || (closed ? 'Grup ditutup.' : 'Grup dibuka.'));
    } catch (error) {
      setGroupManageError(error.message || 'Status grup gagal diubah.');
    } finally {
      setGroupManageBusy(false);
    }
  }

  async function leaveGroup() {
    if (!chat?.id || groupManageBusy || chat.myRole === 'owner') return;
    if (!window.confirm('Keluar dari grup ini? Kamu harus ditambahkan kembali untuk bergabung lagi.')) return;
    setGroupManageBusy(true);
    try {
      await apiRequest(`/api/groups/${chat.id}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      setGroupMenuOpen(false);
      setGroupInfoOpen(false);
      backToHome();
      await loadGroups();
    } catch (error) {
      setGroupManageError(error.message || 'Gagal keluar dari grup.');
    } finally {
      setGroupManageBusy(false);
    }
  }

  async function deleteGroup() {
    if (!chat?.id || chat.myRole !== 'owner' || groupManageBusy) return;
    if (!window.confirm('HAPUS GRUP SECARA PERMANEN? Semua anggota, riwayat chat, dan media grup akan dihapus. Slot grup global langsung tersedia kembali. Tindakan ini tidak dapat dibatalkan.')) return;
    setGroupManageBusy(true);
    try {
      await apiRequest(`/api/groups/${chat.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const deletedId = chat.id;
      setGroups(previous => previous.filter(group => group.id !== deletedId));
      setGroupInfoOpen(false);
      setGroupMenuOpen(false);
      backToHome();
      await loadGroups();
    } catch (error) {
      setGroupManageError(error.message || 'Grup gagal dihapus.');
    } finally {
      setGroupManageBusy(false);
    }
  }

  async function openGroup(group) {
    if (!group?.id) return;
    setMessages([]);
    setChatError('');
    setChatLoading(true);
    setMsg('');

    try {
      const data = await apiRequest(`/api/groups/${group.id}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const detail = data.group;
      if (!detail?.conversation_id) throw new Error('Data percakapan grup tidak lengkap.');

      setGroupInfoOpen(false);
      setGroupMenuOpen(false);
      setMemberMenuId(null);
      setGroupEditName(detail.name || '');
      setGroupEditDescription(detail.description || '');
      setChat({
        kind: 'group',
        id: detail.id,
        name: detail.name,
        description: detail.description,
        avatar_url: detail.avatar_url,
        conversationId: detail.conversation_id,
        memberCount: detail.member_count,
        remainingMessages: detail.remaining_messages,
        cooldownUntil: detail.cooldown_until,
        closedAt: detail.closed_at,
        myRole: detail.my_role,
        members: Array.isArray(data.members) ? data.members : []
      });
    } catch (error) {
      setChatError(error.message || 'Detail grup gagal dimuat.');
      setChat(null);
      setChatLoading(false);
    }
  }

  async function refreshGroup(groupId, showLoading = true) {
    if (!groupId || !token) return;
    if (showLoading) setChatLoading(true);
    setChatError('');

    try {
      const data = await apiRequest(`/api/groups/${groupId}`, {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}` }
      });
      const detail = data.group;
      if (!detail?.conversation_id) throw new Error('Data grup tidak lengkap.');

      setChat(previous => {
        if (!previous || previous.id !== groupId || previous.kind !== 'group') return previous;
        return {
          ...previous,
          name: detail.name,
          description: detail.description,
          avatar_url: detail.avatar_url,
          memberCount: detail.member_count,
          remainingMessages: detail.remaining_messages,
          cooldownUntil: detail.cooldown_until,
          closedAt: detail.closed_at,
          myRole: detail.my_role,
          members: Array.isArray(data.members) ? data.members : []
        };
      });
    } catch (error) {
      setChatError(error.message || 'Pembaruan grup gagal.');
    } finally {
      if (showLoading) setChatLoading(false);
    }
  }

  const tabs = [
    ['Beranda', MessageCircle],
    ['Grup', Users],
    ['Room', Video],
    ['Informasi', Info],
    ['Status', CircleUser],
    ['Profil', CircleUser]
  ];

  // Memeriksa sesi login.
  useEffect(() => {
    let active = true;

    async function checkSession() {
      if (!token) {
        setCurrentUser(null);
        setAuthLoading(false);
        return;
      }

      try {
        const data = await apiRequest('/api/auth/me', {
          headers: {
            Authorization: `Bearer ${token}`
          }
        });

        if (active) {
          setCurrentUser(data.user || data);
        }
      } catch {
        sessionStorage.removeItem('alfath_token');

        if (active) {
          setToken(null);
          setCurrentUser(null);
        }
      } finally {
        if (active) {
          setAuthLoading(false);
        }
      }
    }

    checkSession();

    return () => {
      active = false;
    };
  }, [token]);

  // Mengambil daftar pengguna.
  useEffect(() => {
    if (!token || !currentUser || page !== 'Beranda' || chat) {
      return;
    }

    let active = true;
    const controller = new AbortController();

    setUsersLoading(true);
    setUsersError('');

    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();

        if (query.trim()) {
          params.set('search', query.trim());
        }

        const data = await apiRequest(
          `/api/users?${params.toString()}`,
          {
            headers: {
              Authorization: `Bearer ${token}`
            },
            signal: controller.signal
          }
        );

        if (active) {
          setUsers(Array.isArray(data.users) ? data.users : []);
        }
      } catch (error) {
        if (active && error.name !== 'AbortError') {
          setUsersError(error.message);
          setUsers([]);
        }
      } finally {
        if (active) {
          setUsersLoading(false);
        }
      }
    }, 350);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, currentUser, query, page, chat]);

  // Pencarian calon anggota grup berdasarkan input pengguna.
  useEffect(() => {
    if (
      !token ||
      chat?.kind !== 'group' ||
      !['owner', 'admin'].includes(chat.myRole) ||
      !groupMemberQuery.trim()
    ) {
      setGroupMemberResults([]);
      setGroupMemberSearchLoading(false);
      return;
    }

    let active = true;
    const controller = new AbortController();

    setGroupMemberSearchLoading(true);

    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        params.set('search', groupMemberQuery.trim());

        const data = await apiRequest(
          `/api/users?${params.toString()}`,
          {
            headers: {
              Authorization: `Bearer ${token}`
            },
            signal: controller.signal
          }
        );

        if (active) {
          const existingIds = new Set(
            (chat.members || []).map(member => member.id)
          );

          setGroupMemberResults(
            (Array.isArray(data.users) ? data.users : [])
              .filter(user => !existingIds.has(user.id))
          );
        }
      } catch (error) {
        if (active && error.name !== 'AbortError') {
          setGroupManageError(error.message || 'Pencarian pengguna gagal.');
          setGroupMemberResults([]);
        }
      } finally {
        if (active) setGroupMemberSearchLoading(false);
      }
    }, 350);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    token,
    chat?.id,
    chat?.kind,
    chat?.myRole,
    chat?.members,
    groupMemberQuery
  ]);

  // Membuka atau membuat percakapan pribadi.
  // Chat grup memakai conversationId dari backend dan tidak boleh
  // memicu pembuatan percakapan pribadi.
  useEffect(() => {
    if (!token || !chat?.id || chat?.kind === 'group' || chat.conversationId) {
      return;
    }

    let active = true;

    async function createConversation() {
      setChatLoading(true);
      setChatError('');

      try {
        const data = await apiRequest('/api/conversations/direct', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            userId: chat.id
          })
        });

        const conversationId =
          data.conversationId ||
          data.conversation?.id ||
          data.id;

        if (!conversationId) {
          throw new Error(
            'Server tidak mengirim ID percakapan.'
          );
        }

        if (active) {
          setChat(previous => {
            if (!previous || previous.id !== chat.id) {
              return previous;
            }

            return {
              ...previous,
              conversationId
            };
          });
        }
      } catch (error) {
        if (active) {
          setChatError(error.message);
          setChatLoading(false);
        }
      }
    }

    createConversation();

    return () => {
      active = false;
    };
  }, [token, chat?.id, chat?.conversationId]);

  // Riwayat awal sekali; pesan berikutnya melalui Socket.IO.
  useEffect(() => {
    if (!token || !chat?.conversationId) return;

    let active = true;
    const conversationId = chat.conversationId;
    const socket = socketRef.current;

    function mergeMessages(incoming) {
      setMessages(previous => {
        const merged = new Map(previous.map(message => [message.id, message]));

        for (const message of incoming) {
          if (message?.id) merged.set(message.id, message);
        }

        return [...merged.values()].sort(
          (a, b) => new Date(a.created_at) - new Date(b.created_at)
        );
      });
    }

    function handleNewMessage(message) {
      if (!active || message?.conversation_id !== conversationId) return;
      mergeMessages([message]);

      // Sinkronkan kuota grup saat ada pesan baru, tanpa polling.
      if (
        chat?.kind === 'group' &&
        chat.id &&
        message?.sender_id !== currentUser?.id
      ) {
        void refreshGroup(chat.id, false);
      }
    }

    function joinConversation() {
      if (socket?.connected) {
        socket.emit('conversation:join', conversationId);
      }
    }

    socket?.on('message:new', handleNewMessage);
    socket?.on('connect', joinConversation);
    joinConversation();

    async function loadMessages() {
      try {
        const data = await apiRequest(
          `/api/conversations/${conversationId}/messages`,
          {
            headers: {
              Authorization: `Bearer ${token}`
            }
          }
        );

        if (active) {
          mergeMessages(Array.isArray(data.messages) ? data.messages : []);
          setChatError('');
          setChatLoading(false);
        }
      } catch (error) {
        if (active) {
          setChatError(error.message);
          setChatLoading(false);
        }
      }
    }

    setChatLoading(true);
    loadMessages();

    return () => {
      active = false;
      socket?.off('message:new', handleNewMessage);
      socket?.off('connect', joinConversation);
      socket?.emit('conversation:leave', conversationId);
    };
  }, [token, chat?.conversationId, messagesReloadKey]);

  // Login dan register.
  async function handleAuth(e) {
    e.preventDefault();

    // Mencegah double tap / pengiriman request auth secara bersamaan.
    if (authSubmitting) return;

    setAuthError('');
    setAuthSuccess('');

    const cleanUsername = username.trim();

    if (!/^[a-zA-Z0-9_]{3,30}$/.test(cleanUsername)) {
      setAuthError(
        'Username harus 3–30 karakter dan hanya boleh memakai huruf, angka, atau underscore.'
      );
      return;
    }

    if (password.length < 10 || password.length > 72) {
      setAuthError('Password harus terdiri dari 10–72 karakter.');
      return;
    }

    setAuthSubmitting(true);

    try {
      if (authMode === 'register') {
        await apiRequest('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            username: cleanUsername,
            password
          })
        });

        setAuthMode('login');
        setPassword('');
        setAuthSuccess(
          'Pendaftaran berhasil! Silakan login menggunakan akunmu.'
        );
        return;
      }

      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: cleanUsername,
          password
        })
      });

      if (!data.token) {
        throw new Error('Token login tidak ditemukan dari server.');
      }

      sessionStorage.setItem('alfath_token', data.token);
      setCurrentUser(data.user || { username: cleanUsername });
      setToken(data.token);
      setPassword('');
      setPage('Beranda');
      setQuery('');
    } catch (error) {
      if (authMode === 'register' && error.status === 409) {
        // Bisa terjadi saat akun sebenarnya sudah dibuat pada percobaan
        // sebelumnya tetapi respons suksesnya tidak sampai ke browser.
        setAuthMode('login');
        setPassword('');
        setAuthError('');
        setAuthSuccess('Username ini sudah terdaftar. Silakan login menggunakan akun tersebut.');
      } else if (error.code === 'NETWORK_ERROR') {
        setAuthError(
          authMode === 'register'
            ? 'Koneksi terputus sebelum konfirmasi pendaftaran diterima. Akun mungkin sudah tersimpan. Coba login dengan username dan password ini terlebih dahulu; jangan langsung daftar ulang.'
            : 'Koneksi terputus saat login. Coba login sekali lagi. Jika server sudah menerima permintaan sebelumnya, login ulang tetap aman.'
        );
      } else {
        setAuthError(error.message || 'Permintaan tidak berhasil. Silakan coba lagi.');
      }
    } finally {
      setAuthSubmitting(false);
    }
  }

  // Logout.
  async function handleLogout() {
    const savedToken = token;

    sessionStorage.removeItem('alfath_token');

    setToken(null);
    setCurrentUser(null);
    setChat(null);
    setUsers([]);
    setMessages([]);
    setOverlay(false);
    setPassword('');
    setUsername('');
    setAuthMode('login');
    setAuthError('');
    setAuthSuccess('');

    if (savedToken) {
      try {
        await apiRequest('/api/auth/logout', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${savedToken}`
          }
        });
      } catch {
        // Sesi lokal sudah dihapus.
      }
    }
  }

  function openChat(user) {
    setMessages([]);
    setChatError('');
    setChatLoading(true);
    setMsg('');

    setChat({
      id: user.id,
      name: user.display_name || user.username,
      username: user.username,
      avatar_url: user.avatar_url,
      conversationId: null
    });
  }

  function backToHome() {
    setGroupInfoOpen(false);
    setGroupMenuOpen(false);
    setMemberMenuId(null);
    setChat(null);
    setMessages([]);
    setChatError('');
    setChatLoading(false);
    setMsg('');
    setOverlay(false);
  }

  async function uploadChatFile(file, kind = 'media') {
    if (!file || !chat?.conversationId || sending || groupLocked) return;
    const allowed = kind === 'voice' ? file.type.startsWith('audio/') : (file.type.startsWith('image/') || file.type.startsWith('video/'));
    if (!allowed) { setChatError('Pilih foto atau video.'); return; }
    if (file.size > 100 * 1024 * 1024) { setChatError('Ukuran file maksimal 100 MB.'); return; }
    setSending(true); setChatError('');
    try {
      const form = new FormData();
      form.append('file', file);
      if (kind === 'voice') form.append('kind', 'voice');
      const response = await fetch(`${API_URL}/api/conversations/${chat.conversationId}/attachments`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Upload gagal.');
      if (chat.kind === 'group') await refreshGroup(chat.id, false);
    } catch (error) { setChatError(error.message || 'Upload gagal.'); }
    finally { setSending(false); if (attachmentInputRef.current) attachmentInputRef.current.value = ''; }
  }

  async function toggleVoiceRecording() {
    if (recordingVoice) {
      recorderRef.current?.stop();
      setRecordingVoice(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setChatError('Perekaman voice note tidak didukung browser ini.'); return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus','audio/webm','audio/ogg'].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recordedChunksRef.current = [];
      recorder.ondataavailable = event => { if (event.data.size) recordedChunksRef.current.push(event.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size) await uploadChatFile(new File([blob], `voice-note.${blob.type.includes('ogg') ? 'ogg' : 'webm'}`, { type: blob.type }), 'voice');
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecordingVoice(true);
    } catch (error) { setChatError(error.message || 'Tidak bisa mengakses mikrofon.'); }
  }

  // Mengirim pesan ke backend.
  async function sendMessage(e) {
    e.preventDefault();

    const text = msg.trim();

    if (!text || !chat?.conversationId || sending || groupLocked) {
      return;
    }

    setSending(true);
    setChatError('');

    try {
      await apiRequest(
        `/api/conversations/${chat.conversationId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            body: text
          })
        }
      );

      setMsg('');
      if (chat.kind === 'group') await refreshGroup(chat.id, false);
    } catch (error) {
      setChatError(error.message);
    } finally {
      setSending(false);
    }
  }

  function formatTime(value) {
    if (!value) return '';

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return '';
    }

    return date.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  if (authLoading) {
    return (
      <div className="app" style={centerStyle}>
        <div style={{ textAlign: 'center' }}>
          <div className="brandmark" style={{ margin: 'auto' }}>A</div>
          <h2>Alfath Global</h2>
          <p>Memeriksa sesi akun...</p>
        </div>
      </div>
    );
  }

  // Login dan register.
  if (!token || !currentUser) {
    return (
      <div className="app" style={authPageStyle}>
        <div style={authCardStyle}>
          <div className="brandmark" style={logoStyle}>A</div>

          <h1 style={{ textAlign: 'center', marginBottom: 5 }}>
            Alfath Global
          </h1>

          <p style={{ textAlign: 'center', color: '#888', marginTop: 0 }}>
            Terhubung tanpa batas
          </p>

          <div style={authTabsStyle}>
            <button
              style={authMode === 'login' ? activeAuthTab : authTab}
              disabled={authSubmitting}
              onClick={() => {
                setAuthMode('login');
                setAuthError('');
                setAuthSuccess('');
              }}
            >
              Login
            </button>

            <button
              style={authMode === 'register' ? activeAuthTab : authTab}
              disabled={authSubmitting}
              onClick={() => {
                setAuthMode('register');
                setAuthError('');
                setAuthSuccess('');
              }}
            >
              Daftar
            </button>
          </div>

          <h2 style={{ marginBottom: 5 }}>
            {authMode === 'login'
              ? 'Selamat datang kembali!'
              : 'Buat akun baru'}
          </h2>

          <p style={{ color: '#888', fontSize: 14, marginTop: 0 }}>
            {authMode === 'login'
              ? 'Masuk untuk melanjutkan ke Alfath Global.'
              : 'Daftar untuk mulai menggunakan Alfath Global.'}
          </p>

          <form onSubmit={handleAuth}>
            <label style={fieldLabel}>Username</label>

            <div style={fieldStyle}>
              <User size={19} color="#888" />
              <input
                style={fieldInput}
                value={username}
                onChange={e => setUsername(e.target.value)}
                placeholder="Masukkan username"
                autoComplete="username"
                minLength={3}
                maxLength={30}
                required
              />
            </div>

            <label style={fieldLabel}>Password</label>

            <div style={fieldStyle}>
              <Lock size={19} color="#888" />
              <input
                style={fieldInput}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="Minimal 10 karakter"
                autoComplete={
                  authMode === 'login'
                    ? 'current-password'
                    : 'new-password'
                }
                minLength={10}
                maxLength={72}
                required
              />

              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={eyeButton}
                aria-label="Tampilkan atau sembunyikan password"
              >
                {showPassword
                  ? <EyeOff size={19} />
                  : <Eye size={19} />}
              </button>
            </div>

            {authError && (
              <div style={errorStyle}>{authError}</div>
            )}

            {authSuccess && (
              <div style={successStyle}>{authSuccess}</div>
            )}

            <button
              type="submit"
              style={{
                ...submitStyle,
                opacity: authSubmitting ? 0.7 : 1,
                cursor: authSubmitting ? 'not-allowed' : 'pointer'
              }}
              disabled={authSubmitting}
              aria-busy={authSubmitting}
            >
              {authSubmitting
                ? 'Memproses...'
                : authMode === 'login' ? 'Masuk ke akun' : 'Buat akun'}
            </button>
          </form>

          <p style={{
            textAlign: 'center',
            color: '#999',
            fontSize: 12,
            marginTop: 22
          }}>
            Alfath Global · Komunikasi tanpa batas
          </p>
        </div>
      </div>
    );
  }

  const displayName =
    currentUser.display_name ||
    currentUser.profile?.display_name ||
    currentUser.username ||
    'Pengguna Alfath';

  const groupLocked = chat?.kind === 'group' && (
    Boolean(chat.closedAt) ||
    Number(chat.remainingMessages ?? 100) <= 0 ||
    (chat.cooldownUntil && new Date(chat.cooldownUntil).getTime() > Date.now())
  );

  return (
    <div className={dark ? 'app dark' : 'app'}>
      {chat ? (
        <>
          <header className="chathead">
            <button className="iconbtn" onClick={backToHome}>
              <ArrowLeft />
            </button>

            {chat.kind === 'group' ? (
              <button
                type="button"
                className="chat-title-button"
                onClick={() => {
                  setGroupInfoOpen(value => !value);
                  setGroupMenuOpen(false);
                  setMemberMenuId(null);
                  setGroupEditName(chat.name || '');
                  setGroupEditDescription(chat.description || '');
                }}
                title="Buka info grup"
              >
                <Avatar name={chat.name} image={chat.avatar_url} />
                <span className="grow">
                  <b>{chat.name}</b>
                  <small>{chat.memberCount || 0}/20 anggota · {chat.myRole || 'anggota'}</small>
                </span>
              </button>
            ) : (
              <>
                <Avatar name={chat.name} image={chat.avatar_url} />
                <div className="grow">
                  <b>{chat.name}</b>
                  <small>@{chat.username}</small>
                </div>
              </>
            )}

            {chat.kind === 'group' ? (
              <div className="group-header-actions">
                <button
                  className="iconbtn"
                  type="button"
                  onClick={() => refreshGroup(chat.id)}
                  disabled={chatLoading}
                  title="Muat ulang status grup"
                >
                  <RefreshCw />
                </button>
                <button
                  className="iconbtn"
                  type="button"
                  onClick={() => setGroupMenuOpen(value => !value)}
                  title="Menu grup"
                  aria-expanded={groupMenuOpen}
                >
                  <MoreVertical />
                </button>
                {groupMenuOpen && (
                  <div className="group-action-menu">
                    {['owner', 'admin'].includes(chat.myRole) && (
                      <button type="button" onClick={toggleGroupClosed} disabled={groupManageBusy}>
                        {chat.closedAt ? 'Buka grup' : 'Tutup grup'}
                      </button>
                    )}
                    {chat.myRole !== 'owner' && (
                      <button type="button" onClick={leaveGroup} disabled={groupManageBusy}>
                        Keluar grup
                      </button>
                    )}
                    <button type="button" onClick={() => {
                      setGroupInfoOpen(true);
                      setGroupMenuOpen(false);
                    }}>
                      Info grup
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <>
                <button className="iconbtn" onClick={() => startCall('audio')} title="Panggilan suara">
                  <Phone />
                </button>
                <button className="iconbtn" onClick={() => startCall('video')} title="Panggilan video">
                  <VideoIcon />
                </button>
                <MoreVertical />
              </>
            )}
          </header>

          {chat.kind === 'group' && groupInfoOpen ? (
            <main className="group-info-page">
              <div className="group-info-back">
                <button type="button" className="iconbtn" onClick={() => setGroupInfoOpen(false)}>
                  <ArrowLeft />
                </button>
                <b>Info grup</b>
              </div>

              <section className="group-profile-card">
                <input
                  ref={groupAvatarInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  hidden
                  onChange={event => uploadGroupAvatar(event.target.files?.[0])}
                />
                <button
                  type="button"
                  className="group-avatar-picker"
                  onClick={() => ['owner', 'admin'].includes(chat.myRole) && groupAvatarInputRef.current?.click()}
                  disabled={!['owner', 'admin'].includes(chat.myRole) || groupSaving}
                  title="Ganti foto grup"
                >
                  <Avatar name={chat.name} image={chat.avatar_url} />
                  <span>Ganti foto</span>
                </button>
                <h2>{chat.name}</h2>
                <p>{chat.description || 'Belum ada deskripsi grup.'}</p>
                <small>{chat.memberCount || 0}/20 anggota · {chat.myRole}</small>
              </section>

              {['owner', 'admin'].includes(chat.myRole) && (
                <form className="group-edit-card" onSubmit={saveGroupInfo}>
                  <label>Nama grup</label>
                  <input value={groupEditName} maxLength={60} onChange={event => setGroupEditName(event.target.value)} />
                  <label>Deskripsi</label>
                  <textarea value={groupEditDescription} maxLength={200} rows={3} onChange={event => setGroupEditDescription(event.target.value)} />
                  <button className="primary" type="submit" disabled={groupSaving || !groupEditName.trim()}>
                    {groupSaving ? 'Menyimpan...' : 'Simpan perubahan'}
                  </button>
                </form>
              )}

              <section className="group-members-card">
                <div className="group-section-heading">
                  <b>Anggota</b>
                  <small>{chat.members?.length || 0}/20</small>
                </div>
                {['owner', 'admin'].includes(chat.myRole) && (
                  <div className="group-add-member">
                    <input
                      value={groupMemberQuery}
                      onChange={event => {
                        setGroupMemberQuery(event.target.value);
                        setGroupManageError('');
                      }}
                      placeholder="Cari username untuk menambahkan..."
                    />
                    {groupMemberSearchLoading && <small className="muted">Mencari pengguna...</small>}
                    {groupMemberResults.map(user => (
                      <div className="group-search-result" key={user.id}>
                        <Avatar name={user.display_name || user.username} image={user.avatar_url} />
                        <div className="grow">
                          <b>{user.display_name || user.username}</b>
                          <small>@{user.username}</small>
                        </div>
                        <button type="button" onClick={() => addGroupMember(user)} disabled={groupManageBusy || (chat.members?.length || 0) >= 20}>
                          Tambah
                        </button>
                      </div>
                    ))}
                    {!groupMemberSearchLoading && groupMemberQuery.trim() && groupMemberResults.length === 0 && (
                      <small className="muted">Pengguna tidak ditemukan atau sudah menjadi anggota.</small>
                    )}
                  </div>
                )}

                {(chat.members || []).map(member => (
                  <div className="group-member-row" key={member.id}>
                    <Avatar name={member.display_name || member.username} image={member.avatar_url} />
                    <div className="grow">
                      <b>{member.display_name || member.username || 'Pengguna'}</b>
                      <small>@{member.username} · {member.role}</small>
                    </div>
                    {member.role === 'owner' && <span className="group-role-pill">Owner</span>}
                    {member.role === 'admin' && <span className="group-role-pill">Admin</span>}
                    {member.role !== 'owner' &&
                      (chat.myRole === 'owner' || (chat.myRole === 'admin' && member.role === 'member')) && (
                      <button className="iconbtn member-more" type="button" onClick={() => setMemberMenuId(value => value === member.id ? null : member.id)} title="Aksi anggota">
                        <MoreVertical size={19} />
                      </button>
                    )}
                    {memberMenuId === member.id && (
                      <div className="member-action-menu">
                        {chat.myRole === 'owner' && (
                          <>
                            <button type="button" onClick={() => { changeGroupMemberRole(member); setMemberMenuId(null); }}>
                              {member.role === 'admin' ? 'Jadikan anggota' : 'Jadikan admin'}
                            </button>
                            <button type="button" onClick={() => { transferGroupOwner(member); setMemberMenuId(null); }}>
                              Transfer owner
                            </button>
                          </>
                        )}
                        {(chat.myRole === 'owner' || (chat.myRole === 'admin' && member.role === 'member')) && (
                          <button type="button" onClick={() => { removeGroupMember(member); setMemberMenuId(null); }}>
                            Keluarkan anggota
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </section>

              {chat.myRole === 'owner' && (
                <button className="danger-action" type="button" onClick={deleteGroup} disabled={groupManageBusy}>
                  Hapus grup secara permanen
                </button>
              )}
              {groupManageError && <p className="group-feedback">{groupManageError}</p>}
            </main>
          ) : (
          <main className="messages">
            {chat.kind === 'group' && chat.closedAt && (
              <div className="group-closed-notice">Grup sedang ditutup oleh admin atau owner. Pesan baru dinonaktifkan.</div>
            )}
            {chat.kind === 'group' && groupManageError && (
              <div className="group-action-feedback">{groupManageError}</div>
            )}
            <div className="datepill">
              {chat.kind === 'group'
                ? `Grup · ${Math.max(0, Number(chat.remainingMessages ?? 100))}/100 pesan tersisa`
                : 'Percakapan pribadi'}
            </div>
            {chat.kind === 'group' && chat.cooldownUntil && (
              <div className="empty" style={{ padding: 8 }}>
                Grup dalam cooldown hingga {new Date(chat.cooldownUntil).toLocaleString('id-ID')}
              </div>
            )}

            {chatLoading && (
              <div className="empty">
                <p>Memuat percakapan...</p>
              </div>
            )}

            {chatError && (
              <div className="empty">
                <p>{chatError}</p>
                <button
                  className="primary"
                  onClick={() => {
                    setChatError('');
                    setMessagesReloadKey(previous => previous + 1);
                    if (chat.kind === 'group') {
                      refreshGroup(chat.id);
                    } else {
                      setChat(previous => ({ ...previous, conversationId: null }));
                    }
                  }}
                >
                  Coba lagi
                </button>
              </div>
            )}

            {!chatLoading && !chatError && messages.length === 0 && (
              <div className="empty">
                <div className="emptyicon">
                  <MessageCircle />
                </div>
                <b>Mulai percakapan</b>
                <p>
                  {chat.kind === 'group'
                    ? `Kirim pesan pertama ke grup ${chat.name}.`
                    : `Kirim pesan pertama kepada @${chat.username}.`}
                </p>
              </div>
            )}

            {messages.map((message, index) => {
              const isMine =
                message.sender_id === currentUser.id ||
                message.sender?.id === currentUser.id ||
                message.sender_username === currentUser.username;

              return (
                <div
                  key={message.id || index}
                  style={{
                    display: 'flex',
                    justifyContent: isMine ? 'flex-end' : 'flex-start',
                    margin: '10px 0'
                  }}
                >
                  <div
                    style={{
                      maxWidth: '78%',
                      padding: '10px 13px',
                      borderRadius: 13,
                      background: isMine
                        ? '#16865b'
                        : 'var(--card-bg, #f0f0f0)',
                      color: isMine ? '#fff' : 'inherit',
                      overflowWrap: 'anywhere'
                    }}
                  >
                    {!isMine && (
                      <small style={{
                        display: 'block',
                        fontWeight: 700,
                        marginBottom: 4
                      }}>
                        {message.sender_username ||
                          message.username ||
                          chat.username}
                      </small>
                    )}

                    {message.attachment_url && message.message_type === 'image' && (
                      <img
                        src={`${message.attachment_url}${message.attachment_url.includes("?") ? "&" : "?"}v=${encodeURIComponent(message.id || message.created_at || "1")}`}
                        alt="Lampiran foto"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={e => {
                          e.currentTarget.style.display = 'none';
                        }}
                        style={{
                          display: 'block',
                          maxWidth: '100%',
                          maxHeight: 320,
                          borderRadius: 10,
                          marginBottom: 6
                        }}
                      />
                    )}
                    {message.attachment_url && message.message_type === 'video' && (
                      <video src={message.attachment_url} controls playsInline style={{display:'block',maxWidth:'100%',maxHeight:320,borderRadius:10,marginBottom:6}} />
                    )}
                    {message.attachment_url && message.message_type === 'audio' && (
                      <audio src={message.attachment_url} controls preload="metadata" style={{maxWidth:'100%',display:'block',marginBottom:6}} />
                    )}
                    {message.body && message.message_type !== 'audio' && (
                      <div style={{ whiteSpace: 'pre-wrap' }}>{message.body}</div>
                    )}

                    <small style={{
                      display: 'block',
                      textAlign: 'right',
                      opacity: 0.75,
                      fontSize: 10,
                      marginTop: 5
                    }}>
                      {formatTime(message.created_at)}
                    </small>
                  </div>
                </div>
              );
            })}
          </main>
          )}

          {!groupInfoOpen && <form className="composer" onSubmit={sendMessage}>
            <input ref={attachmentInputRef} type="file" accept="image/*,video/*" hidden onChange={e => uploadChatFile(e.target.files?.[0], 'media')} />
            <button className="iconbtn" type="button" disabled={!chat.conversationId || sending || groupLocked} onClick={() => attachmentInputRef.current?.click()} title="Kirim satu foto atau video">
              <Paperclip />
            </button>
            <button className="iconbtn" type="button" disabled={!chat.conversationId || sending || groupLocked} onClick={toggleVoiceRecording} title={recordingVoice ? 'Selesai merekam voice note' : 'Rekam voice note'} style={{color:recordingVoice?'#d32f2f':undefined}}>
              {recordingVoice ? <Square size={20} /> : <Mic size={20} />}
            </button>

            <input
              value={msg}
              onChange={e => setMsg(e.target.value)}
              placeholder="Tulis pesan..."
              maxLength={5000}
              disabled={!chat.conversationId || sending || groupLocked}
            />

            <button
              className="send"
              type="submit"
              disabled={
                !msg.trim() ||
                !chat.conversationId ||
                sending ||
                groupLocked
              }
              title="Kirim pesan"
            >
              <Send />
            </button>
          </form>}

        </>
      ) : (
        <>
          <header className="top">
            <div className="brand">
              <span className="brandmark">A</span>
              <div>
                <b>Alfath Global</b>
                <small>Terhubung tanpa batas</small>
              </div>
            </div>

            <button
              className="iconbtn"
              onClick={() => setDark(!dark)}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
          </header>

          <main className="content">
            <h1>{page}</h1>

            {page === 'Beranda' && (
              <>
                <div className="search">
                  <Search />

                  <input
                    placeholder="Cari username atau nama..."
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                  />

                  {query && (
                    <button
                      className="iconbtn"
                      onClick={() => setQuery('')}
                      aria-label="Hapus pencarian"
                    >
                      ×
                    </button>
                  )}
                </div>

                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  margin: '22px 0 12px'
                }}>
                  <h3 style={{ margin: 0 }}>
                    {query ? 'Hasil pencarian' : 'Pengguna Alfath Global'}
                  </h3>

                  <button
                    className="iconbtn"
                    onClick={() => setQuery(value => value + ' ')}
                    title="Segarkan daftar"
                  >
                    <RefreshCw size={17} />
                  </button>
                </div>

                {usersLoading && (
                  <div className="empty">
                    <p>Memuat daftar pengguna...</p>
                  </div>
                )}

                {!usersLoading && usersError && (
                  <div className="empty">
                    <p>{usersError}</p>
                    <button
                      className="primary"
                      onClick={() => setQuery(value => value + ' ')}
                    >
                      Coba lagi
                    </button>
                  </div>
                )}

                {!usersLoading && !usersError && users.length === 0 && (
                  <Empty
                    text={
                      query
                        ? 'Pengguna tidak ditemukan.'
                        : 'Belum ada pengguna lain yang terdaftar.'
                    }
                  />
                )}

                {!usersLoading && !usersError &&
                  users.map(user => (
                    <div
                      className="userrow"
                      key={user.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => openChat(user)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openChat(user);
                        }
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <Avatar
                        name={user.display_name || user.username}
                        image={user.avatar_url}
                      />

                      <div className="grow">
                        <b>
                          {user.display_name || user.username}
                        </b>
                        <small>@{user.username}</small>
                      </div>

                      <MessageCircle size={19} />
                    </div>
                  ))}
              </>
            )}

            {page === 'Grup' && (
              <>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <button className="primary" onClick={() => setGroupCreateOpen(v => !v)}>
                    <Plus size={17} /> {groupCreateOpen ? 'Tutup form' : 'Buat grup'}
                  </button>
                  <button type="button" onClick={loadGroups} disabled={groupsLoading}>
                    <RefreshCw size={17} /> Muat ulang
                  </button>
                </div>

                <p className="muted">
                  Maksimal {maxActiveGroups} grup aktif secara global untuk seluruh aplikasi, dan 20 anggota per grup.
                </p>

                {groupCreateOpen && (
                  <form onSubmit={createGroup} style={{ display: 'grid', gap: 10, marginTop: 12 }}>
                    <label>Nama grup</label>
                    <input
                      value={groupName}
                      onChange={e => setGroupName(e.target.value)}
                      placeholder="Nama grup (1-60 karakter)"
                      maxLength={60}
                      required
                    />
                    <label>Deskripsi</label>
                    <textarea
                      value={groupDescription}
                      onChange={e => setGroupDescription(e.target.value)}
                      placeholder="Deskripsi (opsional)"
                      maxLength={200}
                      rows={3}
                    />
                    <button className="primary" type="submit"
                      disabled={groupSubmitting || !groupName.trim()}>
                      {groupSubmitting ? 'Membuat...' : 'Buat grup sekarang'}
                    </button>
                  </form>
                )}

                {groupsError && <p>{groupsError}</p>}
                {groupsLoading && <p className="muted">Memuat daftar grup...</p>}

                {!groupsLoading && groups.length === 0 && !groupsError && (
                  <Empty text="Kamu belum tergabung dalam grup." />
                )}

                {groups.map(group => (
                  <div
                    key={group.id}
                    className="user-row"
                    role="button"
                    tabIndex={0}
                    onClick={() => openGroup(group)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        openGroup(group);
                      }
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <Avatar name={group.name} image={group.avatar_url} />
                    <div className="grow">
                      <b>{group.name}</b>
                      <small>
                        {group.member_count || 0}/20 anggota ·
                        {' '}{Math.max(0, 100 - Number(group.message_count || 0))} pesan tersisa
                      </small>
                      {group.last_message && <small>{group.last_message}</small>}
                      {group.closed_at && <small className="group-list-closed">Grup ditutup admin/owner</small>}
                      {group.cooldown_until && (
                        <small>
                          Cooldown hingga {new Date(group.cooldown_until).toLocaleString('id-ID')}
                        </small>
                      )}
                    </div>
                    <Users size={19} />
                  </div>
                ))}
              </>
            )}

            {page === 'Room' && (
              <>
                <div className="search">
                  <Search />
                  <input placeholder="Cari nama room..." />
                </div>
                <button className="primary">
                  <Plus size={17} /> Buat room
                </button>
                <p className="muted">
                  Maksimal 20 room aktif · 30 peserta per room.
                </p>
                <Empty text="Belum ada room aktif." />
              </>
            )}

            {page === 'Informasi' && (
              <Empty text="Informasi dan pembaruan dari Alfath Global akan tampil di sini." />
            )}

            {page === 'Status' && (
              <>
                <button className="primary">
                  <Plus size={17} /> Tambah status
                </button>
                <Empty text="Status terbaru akan tampil di sini." />
              </>
            )}

            {page === 'Profil' && (
              <>
                <div className="profile">
                  <Avatar
                    name={displayName}
                    image={currentUser.avatar_url}
                    big
                  />

                  <h2>{displayName}</h2>

                  <p className="muted">
                    @{currentUser.username || 'username'}
                  </p>

                  {currentUser.bio && (
                    <p className="muted">{currentUser.bio}</p>
                  )}
                </div>

                <div className="settings">
                  {[
                    'Edit profil',
                    'Privasi & keamanan',
                    'Notifikasi',
                    'Tema tampilan',
                    'Tentang Alfath Global',
                    'Chat developer'
                  ].map(item => (
                    <div className="setting" key={item}>
                      {item}
                      <span>›</span>
                    </div>
                  ))}

                  <button
                    onClick={handleLogout}
                    style={logoutStyle}
                  >
                    <LogOut size={18} />
                    Keluar dari akun
                  </button>
                </div>
              </>
            )}
          </main>

          <nav className="nav">
            {tabs.map(([tab, Icon]) => (
              <button
                key={tab}
                className={page === tab ? 'active' : ''}
                onClick={() => {
                  setPage(tab);
                  setChat(null);
                }}
              >
                <Icon />
                <small>{tab}</small>
              </button>
            ))}
          </nav>
        </>
      )}

      {call && (
        <div style={{
          position: 'fixed',
          top: callMinimized ? (callPosition ? callPosition.y : 'auto') : 0,
          right: callMinimized ? (callPosition ? 'auto' : 12) : 'auto',
          bottom: callMinimized ? (callPosition ? 'auto' : 78) : 'auto',
          left: callMinimized ? (callPosition ? callPosition.x : 'auto') : 0,
          zIndex: 9999, width: callMinimized ? 260 : '100%',
          maxWidth: callMinimized ? 260 : 'none', height: callMinimized ? 'auto' : '100%',
          minHeight: callMinimized ? 76 : '100%', background: callMinimized ? '#10251d' : 'rgba(5,18,13,.97)',
          color: '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center',
          justifyContent: 'center', padding: callMinimized ? 12 : 24, boxSizing: 'border-box',
          borderRadius: callMinimized ? 16 : 0, boxShadow: '0 8px 35px rgba(0,0,0,.3)'
        }}>
          <button onClick={() => setCallMinimized(!callMinimized)} style={{
            position: 'absolute', right: 16, top: 16, border: 0, borderRadius: 9,
            padding: 10, background: '#244b3a', color: '#fff'
          }}>{callMinimized ? 'Perbesar' : 'Minimalkan'}</button>
          <div
            onPointerDown={event => {
              if (!callMinimized || event.button !== 0) return;
              const rect = event.currentTarget.parentElement.getBoundingClientRect();
              callDragRef.current = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height
              };
              setCallPosition({x: rect.left, y: rect.top});
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
              const drag = callDragRef.current;
              if (!drag || drag.pointerId !== event.pointerId) return;
              const maxX = Math.max(0, window.innerWidth - drag.width);
              const maxY = Math.max(0, window.innerHeight - drag.height);
              setCallPosition({
                x: Math.min(maxX, Math.max(0, drag.left + event.clientX - drag.startX)),
                y: Math.min(maxY, Math.max(0, drag.top + event.clientY - drag.startY))
              });
            }}
            onPointerUp={event => {
              if (callDragRef.current?.pointerId === event.pointerId) {
                callDragRef.current = null;
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
              }
            }}
            onPointerCancel={() => { callDragRef.current = null; }}
            style={{
              width: '100%',
              paddingRight: callMinimized ? 75 : 0,
              fontSize: callMinimized ? 15 : 25,
              fontWeight: 700,
              marginBottom: 8,
              touchAction: callMinimized ? 'none' : 'auto',
              userSelect: 'none',
              cursor: callMinimized ? 'grab' : 'default'
            }}
          >
            {call.mode === 'video' ? 'Panggilan video' : 'Panggilan suara'}
          </div>
          <div style={{fontSize: callMinimized ? 12 : 18, opacity: .8, marginBottom: 12}}>
            {call.name || call.username} · {call.status === 'ringing' ? (call.direction === 'incoming' ? 'Panggilan masuk' : 'Memanggil...') : call.status === 'active' ? 'Terhubung' : 'Menghubungkan...'}
          </div>
          {!callMinimized && call.mode === 'video' && (
            <div style={{display:'flex',gap:10,width:'100%',maxWidth:700,justifyContent:'center',flexWrap:'wrap'}}>
              <video ref={remoteVideoRef} autoPlay muted playsInline style={{width:'min(46%,320px)',minWidth:220,background:'#000',borderRadius:14}} />
              <video ref={localVideoRef} autoPlay muted playsInline style={{width:'min(32%,220px)',minWidth:150,background:'#000',borderRadius:14}} />
            </div>
          )}
          <audio ref={remoteAudioRef} autoPlay playsInline />
          {audioBlocked && (
            <button
              onClick={enableRemoteAudio}
              style={{
                padding: '12px 20px',
                marginTop: 10,
                border: 0,
                borderRadius: 24,
                background: '#16865b',
                color: '#fff',
                fontWeight: 700
              }}
            >
              Aktifkan Suara
            </button>
          )}
          {callError && <p style={{color:'#ffd3d3',textAlign:'center'}}>{callError}</p>}
          <div style={{display:'flex',gap:10,marginTop:14,flexWrap:'wrap',justifyContent:'center'}}>
            {call.direction === 'incoming' && call.status === 'ringing' ? (
              <>
                <button onClick={acceptCall} style={{padding:'12px 18px',border:0,borderRadius:24,background:'#16865b',color:'#fff',fontWeight:700}}>Angkat</button>
                <button onClick={() => { socketRef.current?.emit('call:reject',{callId:call.callId}); finishCall(false); }} style={{padding:'12px 18px',border:0,borderRadius:24,background:'#c62828',color:'#fff',fontWeight:700}}>Tolak</button>
              </>
            ) : (
              <>
                <button onClick={toggleMute} style={{padding:'11px 14px',border:0,borderRadius:22}}>{muted ? 'Nyalakan mic' : 'Mute mic'}</button>
                {call.mode === 'video' && <button onClick={toggleCamera} style={{padding:'11px 14px',border:0,borderRadius:22}}>{cameraOff ? 'Nyalakan kamera' : 'Matikan kamera'}</button>}
                <button onClick={() => finishCall(true)} style={{padding:'11px 16px',border:0,borderRadius:22,background:'#c62828',color:'#fff',fontWeight:700}}>Akhiri</button>
              </>
            )}
          </div>
        </div>
      )}
      {callError && !call && <div style={{position:'fixed',zIndex:10000,bottom:18,left:'50%',transform:'translateX(-50%)',background:'#5b2020',color:'#fff',padding:'12px 16px',borderRadius:10,maxWidth:'90%'}}>{callError}</div>}
      <footer>Alfath Global · Starter UI</footer>
    </div>
  );
}

function Avatar({ name, image, big = false }) {
  const [failedImage, setFailedImage] = useState(null);

  useEffect(() => {
    setFailedImage(null);
  }, [image]);

  const initial = (name || 'A').charAt(0).toUpperCase();

  return (
    <div
      className={big ? 'avatar big' : 'avatar'}
      style={{ overflow: 'hidden', flexShrink: 0 }}
    >
      {image && image !== failedImage ? (
        <img
          key={image}
          src={image}
          alt={name || 'Foto profil'}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover'
          }}
          onLoad={() => console.info('[Avatar] gambar berhasil dimuat:', image)}
          onError={() => {
            console.warn('[Avatar] gagal memuat gambar:', image);
            setFailedImage(image);
          }}
        />
      ) : (
        initial
      )}
    </div>
  );
}

function Empty({ text }) {
  return (
    <div className="empty">
      <div className="emptyicon">
        <MessageCircle />
      </div>
      {text}
    </div>
  );
}

const centerStyle = {
  minHeight: '100vh',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center'
};

const authPageStyle = {
  minHeight: '100vh',
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  padding: 20,
  boxSizing: 'border-box'
};

const authCardStyle = {
  width: '100%',
  maxWidth: 420,
  padding: 28,
  borderRadius: 20,
  background: 'var(--card-bg, #fff)',
  boxShadow: '0 8px 35px rgba(0,0,0,0.09)',
  boxSizing: 'border-box'
};

const logoStyle = {
  width: 54,
  height: 54,
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  margin: '0 auto 15px',
  fontSize: 27
};

const authTabsStyle = {
  display: 'flex',
  gap: 8,
  margin: '25px 0'
};

const authTab = {
  flex: 1,
  padding: 12,
  border: '1px solid #ddd',
  borderRadius: 9,
  background: 'transparent',
  cursor: 'pointer'
};

const activeAuthTab = {
  ...authTab,
  background: '#16865b',
  color: '#fff',
  borderColor: '#16865b'
};

const fieldLabel = {
  display: 'block',
  fontSize: 14,
  fontWeight: 600,
  margin: '16px 0 8px'
};

const fieldStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  border: '1px solid #ddd',
  borderRadius: 10,
  padding: '0 12px',
  minHeight: 48
};

const fieldInput = {
  flex: 1,
  minWidth: 0,
  border: 0,
  outline: 0,
  background: 'transparent',
  fontSize: 15
};

const eyeButton = {
  border: 0,
  background: 'transparent',
  cursor: 'pointer',
  display: 'flex',
  padding: 5,
  color: '#888'
};

const submitStyle = {
  width: '100%',
  padding: 14,
  border: 0,
  borderRadius: 10,
  background: '#16865b',
  color: '#fff',
  fontWeight: 700,
  fontSize: 15,
  cursor: 'pointer',
  marginTop: 22
};

const errorStyle = {
  background: '#fff0f0',
  color: '#c62828',
  padding: 11,
  borderRadius: 8,
  fontSize: 13,
  marginTop: 15
};

const successStyle = {
  background: '#eaf8ef',
  color: '#18733c',
  padding: 11,
  borderRadius: 8,
  fontSize: 13,
  marginTop: 15
};

const logoutStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  padding: 15,
  marginTop: 15,
  border: '1px solid #e4baba',
  borderRadius: 10,
  background: 'transparent',
  color: '#c0392b',
  cursor: 'pointer',
  fontSize: 14
};

createRoot(document.getElementById('root')).render(<App />);
