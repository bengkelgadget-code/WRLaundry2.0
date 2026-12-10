<script setup>
import { ref, watch } from 'vue';

const props = defineProps({
    isOpen: Boolean,
    title: String,
    fields: Array,
    initialData: Object,
    isViewOnly: {
        type: Boolean,
        default: false
    }
});

const emit = defineEmits(['close', 'save']);

const formData = ref({});

watch(() => props.isOpen, (newVal) => {
    if (newVal) {
        if (props.initialData) {
            formData.value = { ...props.initialData };
        } else {
            formData.value = {};
            props.fields.forEach(f => {
                formData.value[f.key] = f.type === 'number' ? 0 : '';
            });
        }
        // Jangan pernah mengisi nilai password lama ke dalam input modal
        props.fields.forEach(f => {
            if (f.type === 'password') {
                formData.value[f.key] = '';
            }
        });
    } else {
        formData.value = {};
    }
});

const closeModal = () => {
    emit('close');
};

const saveModal = () => {
    emit('save', { ...formData.value });
};
</script>

<template>
    <Teleport to="body">
        <Transition name="modal-fade">
        <div v-if="isOpen" class="fixed inset-0 z-[99999] flex items-center justify-center p-4">
        <!-- Backdrop -->
        <div class="absolute inset-0 bg-ink/60" @click="closeModal"></div>
        
        <!-- Modal Panel -->
        <div class="modal-panel relative bg-surface rounded-2xl shadow-md border border-line w-full max-w-lg flex flex-col overflow-hidden">
            <!-- Header -->
            <div class="px-6 py-4 border-b border-brand-200 flex justify-between items-center bg-brand-50">
                <h3 class="text-lg font-bold text-ink">{{ title }}</h3>
                <button @click="closeModal" class="w-11 h-11 bg-surface border border-line rounded-full flex items-center justify-center text-muted hover:text-danger-700 hover:bg-danger-50 active:scale-[0.98] transition-[background-color,color,transform] duration-150">
                    <i class="ph-bold ph-x text-xl"></i>
                </button>
            </div>
            
            <!-- Body -->
            <div class="p-6 overflow-y-auto max-h-[70vh] flex flex-col gap-4">
                <template v-for="field in fields" :key="field.key">
                    <div v-if="!field.hidden" class="flex flex-col gap-1.5">
                        <label class="text-xs font-bold text-ink-body uppercase tracking-wide">{{ field.label || field.key }}</label>
                        
                        <textarea v-if="field.type === 'textarea'"
                            v-model="formData[field.key]"
                            rows="3"
                            :disabled="isViewOnly"
                            :class="{'bg-surface-muted cursor-not-allowed text-muted': isViewOnly}"
                            class="w-full px-4 py-2.5 rounded-xl border border-line text-sm font-semibold text-ink-body focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 transition-[border-color,box-shadow] duration-150"></textarea>
                        
                        <select v-else-if="field.type === 'select'"
                            v-model="formData[field.key]"
                            :disabled="isViewOnly"
                            :class="{'bg-surface-muted cursor-not-allowed text-muted': isViewOnly}"
                            class="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-line text-sm font-semibold text-ink-body focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 transition-[border-color,box-shadow] duration-150">
                            <option value="" disabled>-- Pilih {{ field.key }} --</option>
                            <option v-for="opt in field.options" :key="opt" :value="opt">{{ opt }}</option>
                        </select>

                        <input v-else
                            :type="field.type === 'password' ? 'password' : (field.type === 'number' ? 'number' : 'text')"
                            v-model="formData[field.key]"
                            :disabled="isViewOnly || field.disabled"
                            :placeholder="field.placeholder || ''"
                            :autocomplete="field.type === 'password' ? 'new-password' : 'off'"
                            :class="{'bg-surface-muted cursor-not-allowed text-muted': isViewOnly || field.disabled}"
                            class="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-line text-sm font-semibold text-ink-body focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 transition-[border-color,box-shadow] duration-150" />

                        <p v-if="field.hint" class="text-[0.6875rem] font-medium text-muted leading-snug">{{ field.hint }}</p>
                    </div>
                </template>
            </div>
            
            <!-- Footer -->
            <div class="px-6 py-4 border-t border-line flex justify-end gap-2.5 bg-surface-subtle">
                <button @click="closeModal" class="min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold text-ink-body bg-surface border border-line hover:bg-surface-muted active:scale-[0.98] transition-[background-color,transform] duration-150">
                    Tutup
                </button>
                <button v-if="!isViewOnly" @click="saveModal" class="ui-btn-brand px-5 text-sm gap-2">
                    <i class="ph-bold ph-floppy-disk text-base"></i> Simpan
                </button>
            </div>
        </div>
        </div>
        </Transition>
    </Teleport>
</template>

<style scoped>
</style>
