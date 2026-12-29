<script setup>
import { ref, computed } from 'vue';
import { useRouter } from 'vue-router';
import { useAppStore } from '../stores/useAppStore';

const router = useRouter();
const store = useAppStore();

const username = ref('');
const password = ref('');
const isSubmitting = ref(false);
const localError = ref('');

const displayError = computed(() => localError.value || store.authError || '');

const handleLogin = async () => {
    if (isSubmitting.value) return;
    localError.value = '';
    store.authError = '';
    isSubmitting.value = true;

    try {
        const userProfile = await store.loginWithUsername(username.value, password.value);
        const role = store.normalizeUserRole(userProfile?.Role);

        if (role === 'STAFF') {
            await router.replace('/admin/staff');
        } else if (role === 'ADMIN') {
            await router.replace('/admin');
        } else {
            await store.logoutUser('Role akun tidak valid. Akses ditolak.');
            localError.value = 'Role akun tidak valid. Hubungi Admin.';
        }
    } catch (err) {
        localError.value = err?.message || 'Username atau password salah!';
    } finally {
        isSubmitting.value = false;
    }
};
</script>

<template>
    <div id="login-screen" class="fixed inset-0 bg-brand-50 z-[100] flex flex-col items-center justify-center p-6">
        <div id="login-card" class="bg-surface border border-brand-200 rounded-2xl shadow-md w-full max-w-md overflow-hidden flex flex-col fade-in z-10">
            <div id="login-hero-banner" class="p-8 pb-7 bg-tosca-glass text-white flex flex-col items-center relative border-b border-white/20">
                <div class="w-16 h-16 bg-white/15 border border-white/25 rounded-2xl flex items-center justify-center mb-4 shadow-xs overflow-hidden">
                    <i class="ph-bold ph-washing-machine text-3xl text-white"></i>
                </div>
                <h2 class="text-2xl font-black text-white tracking-tight mb-1 text-center">Waroenk Laundry</h2>
                <p class="text-[0.6875rem] text-brand-50 font-bold tracking-widest uppercase">System Authorization</p>
            </div>
            <div class="p-8 sm:p-9 bg-surface">
                <div v-if="displayError" class="mb-5 p-3.5 rounded-xl bg-danger-50 border border-danger-200 text-danger-700 text-xs font-bold flex items-start gap-2.5 fade-in">
                    <i class="ph-bold ph-warning-circle text-base shrink-0 mt-0.5"></i>
                    <span>{{ displayError }}</span>
                </div>
                <form @submit.prevent="handleLogin">
                    <div class="mb-5 group">
                        <label class="block text-[0.6875rem] font-bold text-muted mb-2 uppercase tracking-widest transition-colors duration-150 group-focus-within:text-brand-700">Username</label>
                        <div class="relative flex items-center">
                            <i class="ph-bold ph-user absolute left-4 text-muted text-lg transition-colors duration-150 group-focus-within:text-brand-700"></i>
                            <input type="text" v-model="username" required autocomplete="username" :disabled="isSubmitting" class="w-full min-h-[44px] pl-12 pr-4 py-3 rounded-xl bg-surface-subtle border border-line focus:border-brand-500 focus:bg-surface focus:ring-2 focus:ring-brand-100 outline-none transition-[background-color,border-color,box-shadow] duration-150 font-semibold text-ink text-sm disabled:opacity-60" placeholder="Masukkan username">
                        </div>
                    </div>
                    <div class="mb-7 group">
                        <label class="block text-[0.6875rem] font-bold text-muted mb-2 uppercase tracking-widest transition-colors duration-150 group-focus-within:text-brand-700">Password</label>
                        <div class="relative flex items-center">
                            <i class="ph-bold ph-lock-key absolute left-4 text-muted text-lg transition-colors duration-150 group-focus-within:text-brand-700"></i>
                            <input type="password" v-model="password" required autocomplete="current-password" :disabled="isSubmitting" class="w-full min-h-[44px] pl-12 pr-4 py-3 rounded-xl bg-surface-subtle border border-line focus:border-brand-500 focus:bg-surface focus:ring-2 focus:ring-brand-100 outline-none transition-[background-color,border-color,box-shadow] duration-150 font-semibold text-ink text-sm disabled:opacity-60" placeholder="••••••••">
                        </div>
                    </div>
                    <button type="submit" :disabled="isSubmitting" class="ui-btn-brand w-full min-h-[48px] tracking-wide py-3.5 text-sm disabled:opacity-60 disabled:cursor-not-allowed">
                        <template v-if="isSubmitting">
                            <i class="ph-bold ph-spinner animate-spin mr-2 text-lg"></i> MEMVERIFIKASI...
                        </template>
                        <template v-else>
                            MASUK <i class="ph-bold ph-arrow-right ml-2 text-lg"></i>
                        </template>
                    </button>
                </form>
            </div>
        </div>
    </div>
</template>
