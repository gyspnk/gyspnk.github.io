# Aktivasi kode akses Form Penilaian Pastoral Cup 2026

1. Buka spreadsheet rekap Pastoral Cup 2026 Kelas 5–9 dengan akun panitia yang memiliki akses edit. Buka **Extensions → Apps Script** dan salin isi `Code.gs` ke proyek.
2. Di **Project Settings → Script properties**, isi `SPREADSHEET_ID` dengan ID spreadsheet rekap dan `JUDGE_ACCESS_CODE` dengan kode acak 24 karakter heksadesimal. Salah satu cara menghasilkan kode ialah `openssl rand -hex 12`. Bagikan kode melalui saluran internal panitia.
3. Pilih **Deploy → New deployment → Web app**. Gunakan **Execute as Me** dan **Who has access: Anyone** agar juri dapat memakai kode tanpa akun Google. Akun panitia memberi izin Apps Script mengakses rekap. Pertahankan izin spreadsheet yang sudah ditetapkan.
4. Salin URL web app berakhiran `/exec` ke konstanta `judgeApi` di `pastoral-cup-2026/index.html`, lalu terbitkan melalui GitHub Pages. URL ini boleh ada di repositori. Simpan kode akses hanya di Script properties.
5. Buka menu **Form Penilaian** dari jendela penyamaran. Cek penolakan kode yang salah, lalu masuk dengan kode panitia. Uji penyimpanan dengan baris peserta contoh dan bersihkan baris uji setelah nilai terlihat di tab **Penilaian**.

Juri memakai satu kode bersama dan memilih nomor juri masing-masing. Kode disimpan di memori tab selama sesi. Jika kode diganti di Script properties, sesi lama perlu masuk lagi saat melakukan sinkronisasi. Rekap memakai kolom A–C untuk peserta dan D–Q untuk nilai. Pertahankan posisi baris peserta selama lomba.
