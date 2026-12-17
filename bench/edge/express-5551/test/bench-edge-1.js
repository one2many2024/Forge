// bench edge case: res.redirect() keeps a host-changing malformed URL exactly as given
'use strict'

var express = require('../')
  , request = require('supertest');

describe('res', function(){
  describe('.redirect(url)', function(){
    it('should not encode a malformed url whose host would change', function(done){
      var app = express();

      app.use(function(req, res){
        res.redirect('http://google.com\\@apple.com');
      });

      request(app)
      .get('/')
      .expect('Location', 'http://google.com\\@apple.com')
      .expect(302, done)
    })
  })
})
