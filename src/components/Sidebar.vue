<script setup>
import { computed } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useAppStore } from '../stores/useAppStore';

const props = defineProps({
    isOpen: Boolean
});

const emit = defineEmits(['close']);
const router = useRouter();
const route = useRoute();
const store = useAppStore();

const userProfileName = computed(() =>
    store.currentUser?.['Nama Lengkap'] ||
    store.currentUser?.['Nama User'] ||
    store.currentUser?.Nama ||
    store.currentUser?.Username ||
    'Pengguna'
);
const userProfileRole = computed(() => {
    const r = String(store.currentUser?.Role || '').trim().toUpperCase();
    return (r === 'ADMIN' || r === 'STAFF') ? r : '';
});
const userProfileAvatar = computed(() => userProfileName.value.charAt(0).toUpperCase());

const menuGroups = computed(() => {
    if (userProfileRole.value === 'STAFF') {
        return [
            {
                title: 'MAIN MENU',
                items: [
                    { name: 'Kasir / Staff POS', icon: 'ph-desktop', path: '/admin/staff' }
                ]
            }
        ];
    }

    if (userProfileRole.value !== 'ADMIN') {
        return []; // Default-deny bila role kosong / tidak dikenal
    }
    
    return [
        {
            title: 'MAIN MENU',
            items: [
                { name: 'Dashboard', icon: 'ph-squares-four', path: '/admin' },
                { name: 'Data Transaksi', icon: 'ph-list-dashes', path: '/admin/produksi' },
                { name: 'Kasir / Staff POS', icon: 'ph-desktop', path: '/admin/staff' }
            ]
        },
        {
            title: 'MASTER DATA',
            items: [
                { name: 'Data Pelanggan', icon: 'ph-users', path: '/admin/pelanggan' },
                { name: 'Waktu', icon: 'ph-clock', path: '/admin/layanan-waktu' },
                { name: 'Kiloan', icon: 'ph-scales', path: '/admin/layanan-kiloan' },
                { name: 'Satuan', icon: 'ph-t-shirt', path: '/admin/layanan-satuan' },
                { name: 'Master Pewangi', icon: 'ph-drop', path: '/admin/layanan-pewangi' },
                { name: 'Paket Member', icon: 'ph-star', path: '/admin/layanan-member' }
            ]
        },
        {
            title: 'SYSTEM',
            items: [
                { name: 'Kelola User', icon: 'ph-user-gear', path: '/admin/users' },
                { name: 'Pengaturan', icon: 'ph-gear', path: '/admin/pengaturan' }
            ]
        }
    ];
});

const logout = async () => {
    await store.logoutUser();
    router.push('/');
};

// Handle active state matching (especially for /admin which could falsely match /admin/*)
const isActivePath = (path) => {
    if (path === '/admin') {
        return route.path === '/admin' || route.path === '/admin/';
    }
    return route.path.startsWith(path);
};
</script>

<template>
    <!-- BACKDROP -->
    <div v-if="isOpen" @click="emit('close')" class="fixed inset-0 bg-ink/60 z-[50] transition-opacity duration-200 md:hidden"></div>
    
    <aside :class="['bg-surface w-[260px] h-full border-r border-line shadow-md md:shadow-none flex flex-col transition-transform duration-200 ease-smooth transform absolute md:relative z-[60] shrink-0', isOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0']">
        <div class="h-20 py-3 flex items-center justify-center px-4 border-b border-line shrink-0 gap-3 w-full">
            <button @click="emit('close')" class="md:hidden absolute left-4 w-11 h-11 bg-surface-muted text-muted rounded-xl flex items-center justify-center hover:bg-line active:scale-[0.98] transition-[background-color,transform] duration-150 shrink-0">
                <i class="ph-bold ph-list text-xl"></i>
            </button>
            <div class="flex items-center justify-center overflow-hidden min-w-0 px-1">
                <div class="font-black tracking-tight text-center leading-tight uppercase flex flex-col items-center">
                    <span class="text-brand-600 text-xl md:text-2xl">WAROENK</span>
                    <span class="text-ink text-lg md:text-xl -mt-1">LAUNDRY</span>
                </div>
            </div>
        </div>
        
        <div class="flex-1 overflow-y-auto py-5 px-4 space-y-5">
            <div v-for="group in menuGroups" :key="group.title">
                <h3 class="text-[0.6875rem] font-extrabold text-muted uppercase tracking-widest mb-2.5 px-2">{{ group.title }}</h3>
                <div class="space-y-2">
                    <router-link v-for="item in group.items" :key="item.name" :to="item.path" @click="emit('close')" :class="['min-h-[44px] flex items-center px-4 py-2.5 rounded-xl cursor-pointer transition-[background-color,color,transform] duration-150 ease-smooth group font-bold active:scale-[0.98]', isActivePath(item.path) ? 'bg-brand-700 text-white shadow-xs' : 'text-muted hover:bg-brand-50 hover:text-brand-700 active:bg-brand-100']">
                        <i :class="['ph-bold text-xl mr-3 transition-colors duration-150', item.icon, isActivePath(item.path) ? 'text-white' : 'text-muted group-hover:text-brand-700']"></i>
                        <span class="text-[0.8125rem] tracking-wide">{{ item.name }}</span>
                    </router-link>
                </div>
            </div>
        </div>
        
        <div class="p-4 border-t border-line bg-surface-subtle shrink-0">
            <div class="flex items-center px-3 py-2 rounded-2xl bg-surface shadow-xs border border-line gap-2">
                <div class="w-10 h-10 rounded-xl bg-ink flex items-center justify-center text-white font-black uppercase shrink-0">{{ userProfileAvatar }}</div>
                <div class="flex-1 overflow-hidden">
                    <p class="text-sm font-bold text-ink capitalize truncate">{{ userProfileName }}</p>
                    <p class="text-[0.625rem] font-extrabold text-muted tracking-wider">ROLE: {{ userProfileRole.toUpperCase() }}</p>
                </div>
                <button @click="logout" title="Logout" class="w-11 h-11 flex items-center justify-center rounded-xl hover:bg-danger-50 text-muted hover:text-danger-700 active:scale-[0.98] transition-[background-color,color,transform] duration-150 shrink-0">
                    <i class="ph-bold ph-sign-out text-lg"></i>
                </button>
            </div>
        </div>
    </aside>
</template>
