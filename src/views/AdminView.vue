<script setup>
import { ref, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAppStore } from '../stores/useAppStore';
import Sidebar from '../components/Sidebar.vue';
import Header from '../components/Header.vue';

const isSidebarOpen = ref(false);
const route = useRoute();
const router = useRouter();
const store = useAppStore();

const isAdminUser = computed(() => store.normalizeUserRole(store.currentUser?.Role) === 'ADMIN');

const masterConfig = {
    'pelanggan': 'Data Pelanggan',
    'layanan-waktu': 'Layanan Waktu',
    'layanan-kiloan': 'Layanan Kiloan',
    'layanan-satuan': 'Layanan Satuan',
    'layanan-pewangi': 'Master Pewangi',
    'layanan-member': 'Paket Member',
    'users': 'Kelola User',
    'pengaturan': 'Pengaturan Sistem'
};

const pageTitle = computed(() => {
    if (route.path === '/admin/produksi') return 'Data Transaksi';
    if (route.path === '/admin/pengaturan' || route.name === 'admin-pengaturan') {
        return isAdminUser.value ? 'Pengaturan Sistem' : 'Pengaturan Perangkat';
    }
    if (route.params.sheet && masterConfig[route.params.sheet]) {
        return masterConfig[route.params.sheet];
    }
    return 'Dashboard';
});
</script>

<template>
    <div class="flex h-screen w-full">
        <Sidebar v-if="isAdminUser" :isOpen="isSidebarOpen" @close="isSidebarOpen = false" />
        
        <div id="main-content" class="flex-1 flex flex-col min-w-0 bg-surface-subtle relative overflow-hidden h-full">
            <Header v-if="isAdminUser && route.path !== '/admin/staff'" :title="pageTitle" @toggle-sidebar="isSidebarOpen = !isSidebarOpen" class="shrink-0" />
            <header
                v-else-if="!isAdminUser && route.path !== '/admin/staff'"
                id="staff-settings-topbar"
                class="h-16 bg-surface border-b-2 border-brand-100 flex items-center justify-between px-4 sm:px-6 z-10 shrink-0"
            >
                <div class="flex items-center gap-3 min-w-0">
                    <button
                        id="btn-admin-back-pos"
                        type="button"
                        @click="router.push('/admin/staff')"
                        class="min-h-[44px] px-3.5 py-2 bg-brand-700 hover:bg-brand-800 text-white rounded-xl text-xs font-bold inline-flex items-center gap-2 shadow-xs active:scale-[0.98] transition-[background-color,transform] duration-150 shrink-0"
                    >
                        <i class="ph-bold ph-arrow-left text-base"></i>
                        <span>Kembali ke POS</span>
                    </button>
                    <h1 class="text-base sm:text-lg font-black text-ink tracking-tight truncate">{{ pageTitle }}</h1>
                </div>
            </header>
            <div class="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden">
                <router-view v-slot="{ Component, route: currentRoute }">
                    <Transition name="page-fade" mode="out-in">
                        <component :is="Component" :key="currentRoute.path" />
                    </Transition>
                </router-view>
            </div>
        </div>
    </div>
</template>
