<script setup>
import { ref } from 'vue';
import { useAppStore } from '../stores/useAppStore';
import BluetoothManagerModal from './BluetoothManagerModal.vue';

const props = defineProps({
    title: {
        type: String,
        default: 'Dashboard'
    }
});
const emit = defineEmits(['toggleSidebar']);
const store = useAppStore();

const refreshData = () => {
    store.softRefresh();
};

const loadMoreData = () => {
    store.loadMoreProduksi();
};
</script>

<template>
    <header class="h-16 bg-surface border-b-2 border-brand-100 flex items-center justify-between px-4 sm:px-6 z-10 shrink-0">
        <div class="flex items-center min-w-0">
            <button @click="emit('toggleSidebar')" class="md:hidden min-h-[44px] min-w-[44px] text-brand-700 mr-3 p-2 bg-brand-50 border border-brand-200 hover:bg-brand-100 rounded-xl transition-[background-color,color,transform] duration-150 ease-smooth active:scale-[0.98] flex items-center justify-center">
                <i class="ph-bold ph-list text-xl"></i>
            </button>
            <div class="flex items-center gap-2.5 min-w-0">
                <span class="hidden sm:inline-block w-1.5 h-6 rounded-full bg-brand-600 shrink-0"></span>
                <h1 class="text-lg sm:text-xl font-black text-ink tracking-tight truncate">{{ title }}</h1>
            </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
            <button
                v-if="store.hasMoreProduksi"
                @click="loadMoreData"
                :disabled="store.isLoadingMoreProduksi"
                class="flex items-center gap-1.5 min-h-[44px] text-white bg-brand-700 hover:bg-brand-800 border border-brand-800 px-3 py-2 rounded-xl text-xs font-bold shadow-xs active:scale-[0.98] transition-[background-color,color,transform] duration-150 ease-smooth disabled:opacity-60 num-tabular"
                title="Muat 200 transaksi lebih lama"
            >
                <i :class="['ph-bold text-sm', store.isLoadingMoreProduksi ? 'ph-spinner animate-spin' : 'ph-clock-counter-clockwise']"></i>
                <span class="hidden sm:inline">{{ store.isLoadingMoreProduksi ? 'Memuat...' : 'Muat +200' }}</span>
            </button>
            <button @click="store.isBluetoothModalOpen = true" class="relative min-h-[44px] min-w-[44px] flex items-center justify-center text-brand-700 bg-brand-50 border border-brand-200 hover:bg-brand-100 transition-[background-color,color,transform] duration-150 ease-smooth p-2.5 rounded-xl shadow-xs active:scale-[0.98]" title="Bluetooth Printer">
                <i class="ph-bold ph-printer text-xl"></i>
                <div v-if="store.connectedPrinter" class="absolute -top-1 -right-1 w-3.5 h-3.5 bg-success-500 border-2 border-surface rounded-full"></div>
            </button>
            <button @click="refreshData" :disabled="store.isLoading || store.isSyncing" class="min-h-[44px] min-w-[44px] flex items-center justify-center text-info-700 bg-info-50 border border-info-200 hover:bg-info-100 transition-[background-color,color,transform] duration-150 ease-smooth p-2.5 rounded-xl shadow-xs active:scale-[0.98] disabled:opacity-60" title="Refresh Data">
                <i :class="['ph-bold ph-arrows-clockwise text-xl', (store.isLoading || store.isSyncing) ? 'animate-spin' : '']"></i>
            </button>
        </div>
        
        <BluetoothManagerModal :is-open="store.isBluetoothModalOpen" @close="store.isBluetoothModalOpen = false" />
    </header>
</template>
