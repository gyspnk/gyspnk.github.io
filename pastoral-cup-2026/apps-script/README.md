# Aktivasi kode akses Form Penilaian Pastoral Cup 2026

1. Buka spreadsheet rekap Pastoral Cup 2026 Kelas 5–9 dengan akun panitia yang memiliki akses edit. Buka **Extensions → Apps Script** dan salin isi `Code.gs` ke proyek.
2. Di **Project Settings → Script properties**, isi `SPREADSHEET_ID` dengan ID spreadsheet rekap dan `JUDGE_ACCESS_CODE` dengan kode acak 24 karakter heksadesimal. Salah satu cara menghasilkan kode ialah `openssl rand -hex 12`. Bagikan kode melalui saluran internal panitia.
3. Pilih **Deploy → New deployment → Web app**. Gunakan **Execute as Me** dan **Who has access: Anyone** agar juri dapat memakai kode tanpa akun Google. Akun panitia memberi izin Apps Script mengakses rekap. Pertahankan izin spreadsheet yang sudah ditetapkan.
4. Salin URL web app berakhiran `/exec` ke konstanta `judgeApi` di `pastoral-cup-2026/index.html`, lalu terbitkan melalui GitHub Pages. URL ini boleh ada di repositori. Simpan kode akses hanya di Script properties.
5. Buka menu **Form Penilaian** dari jendela penyamaran. Cek penolakan kode yang salah, lalu masuk dengan kode panitia. Uji penyimpanan dengan baris peserta contoh dan bersihkan baris uji setelah nilai terlihat di tab **Penilaian**.

Presenter dan Form Penilaian memakai kode bersama dari `JUDGE_ACCESS_CODE`. Pemegang kode dapat mengirim daftar dan hasil undian di Presenter serta mengisi nilai di Form Penilaian. Kode disimpan di memori tab selama sesi. Jika kode diganti di Script properties, sesi lama perlu masuk lagi saat melakukan sinkronisasi. Rekap memakai kolom A–C untuk peserta dan D–Q untuk nilai. Pertahankan posisi baris peserta selama lomba.

## Daftar peserta dari Undian

1. Masuk ke Presenter dengan kode yang sama dengan Form Penilaian. Buka **Undian**. Untuk Vokal Solo dan Ranking 1 Alkitab, isi satu nama per baris dan klik **Simpan daftar**. Ranking 1 tidak memakai roda undian.
2. Untuk Dance Beregu dan Vokal Grup Rohani, Presenter menyiapkan satu entri per Kelas 5–9 secara otomatis. Peserta yang disimpan tampil di Form Penilaian sebelum roda diputar.
3. Jika daftar diisi langsung di tab **Undian**, masukkan cabang, nama, dan kelas di A–C. Nomor undian di D boleh kosong. Form Penilaian menarik peserta baru saat membaca ulang rekap.

Presenter membaca nama dan nomor langsung dari tab **Undian** saat masuk. Jika ada daftar yang masih tertinggal di perangkat dari versi lama, tombol **Pulihkan draf lama** membukanya di editor untuk diperiksa dan disimpan. **Simpan daftar** menambahkan peserta, dan koreksi peserta yang sudah tercatat dilakukan pada tab rekap sebelum penilaian dimulai.

Pengiriman ulang mencocokkan nama dalam cabang perorangan dan tingkat kelas dalam cabang beregu. Nomor yang sudah tercatat dilindungi dari penimpaan. Peserta baru ditambahkan di bawah data yang ada, sehingga nomor baris untuk nilai tetap sama. Kolom kelas pada daftar perorangan bersifat opsional untuk pengumuman cabang dan dipakai untuk rekap poin Juara Umum.

Di bagian pengumuman Presenter, **Ambil hasil juri** menggunakan sesi Presenter untuk membaca hasil terbaru dari Sheets.

