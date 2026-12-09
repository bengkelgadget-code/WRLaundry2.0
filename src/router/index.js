import { createRouter, createWebHashHistory } from 'vue-router';
import LoginView from '../views/LoginView.vue';
import AdminView from '../views/AdminView.vue';
import DashboardView from '../views/DashboardView.vue';
import ProduksiView from '../views/ProduksiView.vue';
import PengaturanView from '../views/PengaturanView.vue';
import StaffView from '../views/StaffView.vue';
import MasterDataView from '../views/MasterDataView.vue';

const router = createRouter({
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      name: 'login',
      component: LoginView
    },
    {
      path: '/admin',
      component: AdminView,
      children: [
        {
          path: '',
          name: 'admin-dashboard',
          component: DashboardView
        },
        {
          path: 'produksi',
          name: 'admin-produksi',
          component: ProduksiView
        },
        {
          path: 'pengaturan',
          name: 'admin-pengaturan',
          component: PengaturanView
        },
        {
          path: 'staff',
          name: 'admin-staff',
          component: StaffView
        },
        {
          path: ':sheet',
          name: 'admin-master',
          component: MasterDataView
        }
      ]
    },
    {
      path: '/staff',
      redirect: '/admin/staff'
    }
  ]
});

// Setup Firebase Auth guard (default-deny; localStorage TIDAK pernah dipercaya sebagai otorisasi)
router.beforeEach(async (to, from) => {
  const { useAppStore } = await import('../stores/useAppStore');
  const store = useAppStore();

  // Jika navigasi berasal dari halaman admin menuju login setelah sesi lokal dihapus (mis. logout di StaffView)
  if (from.path.startsWith('/admin') && to.name === 'login' && !store.currentUser && !localStorage.getItem('zettbotUserAuth')) {
    await store.logoutUser();
    return true;
  }

  // Wajib menunggu Firebase Auth state + validasi ID token; abaikan zettbotUserAuth sebagai bukti login
  const fbUser = await store.waitForAuthReady();

  if (!fbUser) {
    store.clearCurrentUserSession();
    if (to.name !== 'login') {
      return { name: 'login' };
    }
    return true;
  }

  // Ambil profil, keberadaan, status aktif, dan Role langsung dari node users di RTDB berdasarkan UID
  const userProfile = await store.resolveAuthenticatedUser(fbUser, true);
  const role = store.normalizeUserRole(userProfile?.Role);

  if (!userProfile || !role) {
    if (to.name !== 'login') {
      return { name: 'login' };
    }
    return true;
  }

  // Sudah terautentikasi dan valid: cegah masuk ke halaman login
  if (to.name === 'login' || to.path === '/') {
    if (role === 'STAFF') {
      return '/admin/staff';
    }
    if (role === 'ADMIN') {
      return '/admin';
    }
  }

  // Batasi Staff hanya ke halaman POS Staff (/admin/staff); Pengaturan & Master Data dilarang
  if (role === 'STAFF') {
    if (to.path !== '/admin/staff') {
      return '/admin/staff';
    }
    return true;
  }

  if (role === 'ADMIN') {
    return true;
  }

  // Default-deny untuk role yang tidak dikenal
  await store.logoutUser('Akses ditolak: role pengguna tidak dikenal.');
  return { name: 'login' };
});

export default router;
