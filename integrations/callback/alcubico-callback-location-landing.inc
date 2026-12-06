# Landing de alcubico.voxtilabs.cl: el mismo servicio de llamadas, con la ruta
# propia del dominio raiz. Incluir dentro del servidor HTTPS de la landing.
location = /api/contacto/llamada {
    client_max_body_size 1k;
    limit_req zone=alcubico_callback burst=2 nodelay;
    limit_req_status 429;
    proxy_connect_timeout 2s;
    proxy_read_timeout 35s;
    proxy_set_header Host $host;
    proxy_pass http://127.0.0.1:3102/api/contacto/llamada;
}
